// Worker process entry: runs background work against an active PostgreSQL database.
import fs from 'node:fs';
import { loadConfig } from '../config/index.mjs';
import { peekBoot } from '../database/boot-decision.mjs';
import { bootExitCode } from '../kernel/errors.mjs';
import { installSignalHandlers } from '../kernel/signals.mjs';
import { createLogger } from '../log/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { assertNodeSupported } from '../runtime/node-policy.mjs';
import { openSystemStore } from '../store/index.mjs';
import { checkWorkerSetup, WorkerRefusal } from '../worker/preconditions.mjs';
import { runWorker } from '../worker/worker.mjs';

export async function worker({ env, stderr }) {
  let config;
  try {
    assertNodeSupported();
    config = loadConfig(env);
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err.message}\n`);
    return EXIT.config;
  }
  const logger = createLogger({ level: config.logLevel });
  const systemDb = config.paths.systemDb;
  if (!fs.existsSync(systemDb)) {
    stderr.write('the worker needs an existing system store; start serve once before the worker\n');
    return EXIT.config;
  }
  /** @type {{ provider: string, state: string } | null} */
  let record = null;
  try {
    const raw = await openSystemStore({ filePath: systemDb });
    try {
      record = await peekBoot(raw);
    } finally {
      await raw.close();
    }
    checkWorkerSetup({ config, record });
  } catch (error) {
    if (error instanceof WorkerRefusal) {
      stderr.write(`${error.message}\n`);
      return error.exitCode;
    }
    logger.error('worker_precheck_failed', { error });
    return bootExitCode(error);
  }

  try {
    const handle = await runWorker({ config, logger, env });
    installSignalHandlers({
      shutdown: () => handle.shutdown(),
      logger,
    });
    const outcome = /** @type {{ ok?: boolean, restart?: boolean }} */ (await handle.done);
    if (outcome?.restart === true) {
      logger.info('worker_restart_requested', { note: 'reload limit reached; exit 0 for the supervisor' });
      return EXIT.ok;
    }
    return outcome?.ok === false ? EXIT.failure : null;
  } catch (error) {
    if (error instanceof WorkerRefusal) {
      stderr.write(`${error.message}\n`);
      return error.exitCode;
    }
    logger.error('worker_failed', { error });
    return bootExitCode(error);
  }
}
