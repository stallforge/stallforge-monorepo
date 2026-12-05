// A real kernel with plugins in the image folder (official trust, approved implicitly) and in the data folder (reviewed trust,
// waiting for approval), on a free port.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

export async function bootMixed(t, { image = [], data = [], env = {}, dir = tempDir(t), adapter = {}, ...rest } = {}) {
  for (const key of ['__pings', '__envelopes', '__order', '__sink', '__break', '__leak']) delete globalThis[key];
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const list = [
    ...image.map((plugin) => {
      writePlugin(imageDir, plugin.name, plugin);
      return {
        name: plugin.name,
        dir: path.join(imageDir, plugin.name),
        enabled: true,
        trust: plugin.trust ?? 'official',
      };
    }),
    ...data.map((plugin) => {
      writePlugin(path.join(dir, 'plugins'), plugin.name, plugin);
      return { name: plugin.name, dir: plugin.name, enabled: true, trust: plugin.trust ?? 'reviewed' };
    }),
  ];
  fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify(list));
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey), ...env },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true }, ...adapter }),
    ...rest,
  });
}

export const until = async (check, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out waiting for a condition');
};
export const codeOf = (promise) =>
  promise.then(
    () => null,
    (error) => error.code,
  );
