// Entry file of the permission-limited rebuild process. It is started as `node --permission ... child.mjs <source> <out>`
// with an empty environment. It first tries every thing the build must not be able to do and prints one JSON line
// with the result, then (only when every attempt was denied) builds the plugin and prints a second JSON line.
// Imports are Node built-ins, the author tooling and the one runners module (it holds the process-start control).
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { env } from 'node:process';
import { Worker } from 'node:worker_threads';
import { checkPlugin } from '#cli';
import { sha256, writeBundle } from '#cli/bundle';
import { spawnAttempt } from '../runners.mjs';

const [sourceDir, outDir] = process.argv.slice(2);

/** @param {unknown} row */
const say = (row) => process.stdout.write(`${JSON.stringify(row)}\n`);

/** @param {() => unknown} attempt */
async function denied(attempt) {
  try {
    await attempt();
    return 'allowed';
  } catch (error) {
    const err = /** @type {{ code?: string, name?: string, cause?: { code?: string } }} */ (error);
    if (err?.code === 'ERR_ACCESS_DENIED' || err?.cause?.code === 'ERR_ACCESS_DENIED') return 'denied';
    return `other:${err?.code ?? err?.name}`;
  }
}

const probes = {
  net_connect: await denied(
    () =>
      new Promise((resolve, reject) => {
        const socket = net.connect({ host: '192.0.2.1', port: 443 });
        socket.setTimeout(3000, () => socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
        socket.once('connect', () => {
          socket.destroy();
          resolve(undefined);
        });
        socket.once('error', reject);
      }),
  ),
  dns_lookup: await denied(() => dns.promises.lookup('example.test')),
  fetch: await denied(() => fetch('https://example.test/')),
  spawn: await denied(() => spawnAttempt()),
  worker: await denied(
    () =>
      new Promise((resolve, reject) => {
        const worker = new Worker('0', { eval: true });
        worker.once('online', () => {
          worker.terminate();
          resolve(undefined);
        });
        worker.once('error', reject);
      }),
  ),
  read_outside: await denied(() => fs.readFileSync('/etc/passwd')),
  write_outside: await denied(() => fs.writeFileSync(path.join(path.dirname(sourceDir), 'probe-write'), 'x')),
};
const envKeys = Object.keys(env).length;
say({ probes, env_keys: envKeys });

const clean = envKeys === 0 && Object.values(probes).every((value) => value === 'denied');
if (clean) {
  try {
    // The bundler writes its scratch files under the temporary folder and reads them back, so the folder is a
    // child of the one writable folder. It lives only inside this process; the environment was counted above.
    const scratch = path.join(outDir, 'tmp');
    fs.mkdirSync(scratch, { recursive: true });
    env.TMPDIR = scratch;
    const result = await checkPlugin(sourceDir, { builds: 1 });
    if (!result.manifest || !result.bundle || result.errors.length > 0) {
      say({ error: result.errors[0] ?? 'check failed' });
      process.exitCode = 1;
    } else {
      const written = writeBundle({
        outRoot: outDir,
        raw: /** @type {any} */ (result.raw),
        manifest: result.manifest,
        bundle: result.bundle,
        sourceDir,
      });
      fs.rmSync(scratch, { recursive: true, force: true });
      say({ folder: path.basename(written.dir), sha256: sha256(result.bundle) });
    }
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    say({ error: String(err?.message ?? error).split('\n')[0] });
    process.exitCode = 1;
  }
}
