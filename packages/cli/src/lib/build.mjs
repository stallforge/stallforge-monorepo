import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rolldown } from 'rolldown';
import own from '../../package.json' with { type: 'json' };
import { SDK_PACKAGE } from './names.mjs';
import { packageInfo } from './package-info.mjs';

export const BUNDLER = 'rolldown';
export const BUNDLER_PIN = own.dependencies.rolldown;
export const BUNDLER_VERSION = packageInfo(BUNDLER).version;

// One clean build to a temporary folder; returns the bytes of the single file. The second build of a publish uses
// a different, longer folder name so the folder cannot leak into the output unnoticed. Settings are fixed here
// (single-file ES module, minified, no source map, node platform); a plugin has no bundler setting of its own.
export async function buildBundle(dir, entry, index = 0) {
  const out = fs.mkdtempSync(
    path.join(os.tmpdir(), index === 0 ? 'bundle-' : 'bundle-second-build-in-a-longer-folder-name-'),
  );
  const file = path.join(out, 'index.mjs');
  let bundle;
  try {
    bundle = await rolldown({
      input: path.resolve(dir, entry),
      platform: 'node',
      external: [SDK_PACKAGE],
      logLevel: 'silent',
    });
    await bundle.write({ file, format: 'esm', minify: true, sourcemap: false });
    return fs.readFileSync(file);
  } finally {
    await bundle?.close();
    fs.rmSync(out, { recursive: true, force: true });
  }
}
