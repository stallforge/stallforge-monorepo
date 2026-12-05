// Used by the image health check: exit 0 when the liveness route answers 200, otherwise 1.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config/index.mjs';
import { applyContainerDefaults } from './container-env.mjs';

async function probe(url, { timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const answer = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  return answer.status === 200;
}

export async function liveness({ env = process.env, timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const config = /** @type {{ host: string, port: number }} */ (
    /** @type {unknown} */ (loadConfig(applyContainerDefaults(env)))
  );
  const host = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${config.port}/health/live`;
  return probe(url, { timeoutMs, fetchImpl });
}

export async function workerLiveness({ env = process.env, timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const config = /** @type {{ host: string, workerHealthPort: number }} */ (
    /** @type {unknown} */ (loadConfig(applyContainerDefaults(env)))
  );
  const host = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${config.workerHealthPort}/health/live`;
  try {
    return await probe(url, { timeoutMs, fetchImpl });
  } catch {
    return false;
  }
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (invoked) {
  const role = process.argv[2];
  const run = role === 'worker' ? workerLiveness : liveness;
  run().then(
    (ok) => process.exit(ok ? 0 : 1),
    () => process.exit(1),
  );
}
