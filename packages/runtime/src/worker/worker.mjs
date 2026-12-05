// One worker instance = one kernel without a public listener plus a health port and an epoch watcher.
import path from 'node:path';
import { createKernel } from '../kernel/assemble.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { readPluginEpoch } from './epoch.mjs';
import { createWorkerHealth } from './health.mjs';

export const MAX_IN_PROCESS_RELOADS = 10;

function resolveImageDir(config) {
  return defaultImageDir() ?? path.join(config.paths.dataDir, 'image');
}

/**
 * @param {{
 *   config: any,
 *   logger: any,
 *   env?: NodeJS.ProcessEnv,
 *   epochPollMs?: number,
 *   makeKernel?: typeof createKernel,
 * }} options
 */
export async function startWorkerInstance({ config, logger, env, epochPollMs = 2000, makeKernel = createKernel }) {
  const kernel = /** @type {any} */ (await makeKernel({ config, logger, env, imageDir: resolveImageDir(config) }));
  if (kernel.degraded === true) {
    await kernel.shutdown('worker_refused');
    throw new Error('the database is unreachable');
  }
  /** @type {string | null} */
  let reason = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {Awaited<ReturnType<typeof createWorkerHealth>> | null} */
  let health = null;
  /** @type {(why: string) => void} */
  let release = () => undefined;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const finish = (why) => {
    if (reason === null) {
      reason = why;
      release(why);
    }
  };
  try {
    await kernel.start({ listen: false });
    await kernel.background.start({ force: true });
    const epoch = await readPluginEpoch(kernel.store);
    health = await createWorkerHealth({
      kernel,
      host: config.host,
      port: config.workerHealthPort,
      logger,
    });
    const poll = async () => {
      if (reason !== null) return;
      try {
        if ((await readPluginEpoch(kernel.store)) !== epoch) return finish('epoch');
      } catch (error) {
        logger.warn('worker_epoch_poll_failed', { error });
      }
      timer = setTimeout(poll, epochPollMs);
      timer.unref?.();
    };
    timer = setTimeout(poll, epochPollMs);
    timer.unref?.();
  } catch (error) {
    if (timer) clearTimeout(timer);
    await health?.close();
    await kernel.shutdown('worker_start_failed').catch(() => {});
    throw error;
  }
  return {
    kernel,
    wait: () => waiting,
    requestShutdown: () => finish('shutdown'),
    async stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        await health?.close();
      } catch {
        /* health already closed */
      }
      try {
        return await kernel.shutdown(reason ?? 'stop');
      } catch {
        return { ok: true };
      }
    },
  };
}

/**
 * @param {{
 *   config: any,
 *   logger: any,
 *   env?: NodeJS.ProcessEnv,
 *   epochPollMs?: number,
 *   maxReloads?: number,
 *   makeKernel?: typeof createKernel,
 * }} options
 */
export async function runWorker({ config, logger, env, epochPollMs, maxReloads = MAX_IN_PROCESS_RELOADS, makeKernel }) {
  /** @type {Awaited<ReturnType<typeof startWorkerInstance>> | null} */
  let current = null;
  let shuttingDown = false;
  const done = (async () => {
    for (let reloads = 1; ; reloads += 1) {
      current = await startWorkerInstance({ config, logger, env, epochPollMs, makeKernel });
      if (shuttingDown) current.requestShutdown();
      const why = await current.wait();
      const outcome = await current.stop();
      if (why === 'shutdown' || outcome?.ok === false) return outcome ?? { ok: true };
      logger.info('worker_reload', { reason: why, reloads });
      if (reloads >= maxReloads) return { ok: true, restart: true };
    }
  })();
  return {
    done,
    shutdown: async () => {
      shuttingDown = true;
      current?.requestShutdown();
      return done;
    },
  };
}
