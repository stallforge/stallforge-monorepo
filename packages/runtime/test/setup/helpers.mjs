// @ts-nocheck
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { freshTarget, registerTestCleanup, skipPg } from '../cutover/helpers.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';

export { adminSession, freshTarget, registerTestCleanup, skipPg, tempDir, variable };

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

export function installDatabasePlugin(imageDir) {
  if (!BUNDLE || !fs.existsSync(BUNDLE)) throw new Error('PG_PLUGIN_BUNDLE is missing');
  const dest = path.join(imageDir, 'database-postgres');
  fs.cpSync(path.dirname(BUNDLE), dest, { recursive: true });
  return dest;
}

export async function bootWithDatabase(t, { dir = tempDir(t), dbEnabled = true } = {}) {
  const imageDir = tempDir(t);
  installDatabasePlugin(imageDir);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'database-postgres',
        dir: path.join(imageDir, 'database-postgres'),
        enabled: dbEnabled,
        trust: 'official',
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  const started = await boot(t, {
    dir,
    env: {
      ...variable('MASTER_KEY', masterKey),
      ...variable('GATE_DRAIN_MS', '2000'),
      ...variable('DRAIN_MS', '1000'),
    },
    imageDir,
    createLoader: (context) =>
      createKernelLoader(context, {
        network: { allowLoopback: true },
        backend: context.backend,
        hostOptions: context.hostOptions,
        scope: context.scope,
      }),
  });
  return { ...started, imageDir, masterKey };
}
