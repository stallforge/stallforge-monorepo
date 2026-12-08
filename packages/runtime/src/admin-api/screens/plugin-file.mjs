// Read a plugin-shipped screen JSON file with the same folder containment rule as bundle loading.
import fs from 'node:fs';
import path from 'node:path';
import { TREE_MAX_BYTES } from '#contracts/admin/limits';
import { validateScreenText } from './validate.mjs';

const within = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** @type {Map<string, { mtimeMs: number, result: object }>} */
const cache = new Map();

/**
 * @param {{ dir: string, manifest: object, name: string }} plugin
 * @param {string} screenId
 */
export function readPluginScreen(plugin, screenId) {
  const screens = Array.isArray(plugin.manifest?.screens) ? plugin.manifest.screens : [];
  const declared = screens.find((item) => item?.id === screenId);
  if (declared === undefined) return { ok: false, code: 'not_found', message: 'No such plugin screen.' };

  const root = path.resolve(plugin.dir);
  let rootReal;
  try {
    rootReal = fs.realpathSync(root);
  } catch {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }

  const candidate = path.resolve(root, declared.file);
  if (!within(root, candidate) && candidate !== root) {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }

  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }
  if (!within(rootReal, real) && real !== rootReal) {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }

  let info;
  try {
    info = fs.statSync(real);
  } catch {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }
  if (!info.isFile() || info.size > TREE_MAX_BYTES) {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }

  const cacheKey = `${real}:${info.mtimeMs}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit.result;

  let text;
  try {
    text = fs.readFileSync(real, 'utf8');
  } catch {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }
  if (Buffer.byteLength(text, 'utf8') > TREE_MAX_BYTES) {
    return { ok: false, code: 'not_found', message: 'No such plugin screen.' };
  }

  const validated = validateScreenText(text);
  /** @type {object} */
  let result;
  if (!validated.valid) {
    result = {
      ok: false,
      code: 'manifest_invalid',
      message: 'the plugin screen file is not a valid screen tree',
      problems: validated.problems,
      permission: declared.permission,
    };
  } else {
    result = {
      ok: true,
      plugin: plugin.name,
      id: screenId,
      tree: validated.tree,
      text: validated.text,
      permission: declared.permission,
      readonly: true,
    };
  }
  cache.set(cacheKey, { mtimeMs: info.mtimeMs, result });
  return result;
}

export function clearPluginScreenCache() {
  cache.clear();
}
