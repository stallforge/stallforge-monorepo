import fs from 'node:fs';
import path from 'node:path';
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { SDK_VERSION } from '#sdk';

// Reads and checks plugin.json in a folder. Every error line starts with the plugin name.
export function readManifest(dir) {
  const label = path.basename(path.resolve(dir));
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8');
  } catch {
    return {
      name: label,
      raw: null,
      manifest: null,
      errors: [`${label}: plugin.json was not found in ${path.resolve(dir)}`],
    };
  }
  let raw = null;
  try {
    raw = JSON.parse(text);
  } catch {
    // validateManifestText reports the parse error below
  }
  /** @type {any} */
  const parsed = raw;
  const name = typeof parsed?.name === 'string' ? parsed.name : label;
  const check = validateManifestText(text);
  if (!check.ok) return { name, raw, manifest: null, errors: check.errors.map((error) => `${name}: ${error}`) };
  /** @type {any} */
  const manifest = check.manifest;
  const errors = [];
  if (!sdkSatisfies(manifest.sdk, SDK_VERSION)) errors.push(`${name}: sdk: ${explainRange(manifest.sdk, SDK_VERSION)}`);
  if (manifest.entry === undefined) errors.push(`${name}: entry: a plugin needs an entry file to build a bundle`);
  return { name, raw, manifest, errors };
}
