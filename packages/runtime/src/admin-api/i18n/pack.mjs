// Load a plugin translation pack with containment, size, key-prefix and markup rules.
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 200 * 1024;
const MAX_KEYS = 2000;
// Hyphens are allowed so keys can start with the plugin name (plugin names may include hyphens).
const KEY_PATTERN = /^[a-z][a-z0-9_.-]{0,100}$/;
const RESERVED = Object.freeze([
  'nav',
  'shell',
  'generic',
  'auth',
  'connection',
  'plugins',
  'users',
  'roles',
  'settings',
  'jobs',
  'audit',
  'health',
  'branding',
  'security',
  'preferences',
  'screens',
  'home',
  'common',
]);

const within = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/**
 * @param {{ manifest: object, pluginDir: string, locale: string }} input
 * @returns {{ ok: true, strings: Record<string, string> } | { ok: false, code: string, message: string }}
 */
export function loadPack({ manifest, pluginDir, locale }) {
  const name = typeof manifest?.name === 'string' ? manifest.name : '';
  if (name === '' || RESERVED.includes(name.split('.')[0] ?? '') || RESERVED.includes(name)) {
    return { ok: false, code: 'bad_input', message: 'Plugin name is reserved for core strings.' };
  }

  const translations =
    manifest?.translations !== null &&
    typeof manifest?.translations === 'object' &&
    !Array.isArray(manifest.translations)
      ? manifest.translations
      : null;
  if (translations === null || typeof translations[locale] !== 'string' || translations[locale] === '') {
    return { ok: false, code: 'not_found', message: 'No translation file for this locale.' };
  }

  const root = path.resolve(pluginDir);
  let rootReal;
  try {
    rootReal = fs.realpathSync(root);
  } catch {
    return { ok: false, code: 'not_found', message: 'No translation file for this locale.' };
  }

  const candidate = path.resolve(root, translations[locale]);
  if (!within(root, candidate) && candidate !== root) {
    return { ok: false, code: 'bad_input', message: 'Translation path leaves the plugin folder.' };
  }

  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return { ok: false, code: 'not_found', message: 'No translation file for this locale.' };
  }
  if (!within(rootReal, real) && real !== rootReal) {
    return { ok: false, code: 'bad_input', message: 'Translation path leaves the plugin folder.' };
  }

  let info;
  try {
    info = fs.statSync(real);
  } catch {
    return { ok: false, code: 'not_found', message: 'No translation file for this locale.' };
  }
  if (!info.isFile()) {
    return { ok: false, code: 'not_found', message: 'No translation file for this locale.' };
  }
  if (info.size > MAX_BYTES) {
    return { ok: false, code: 'payload_too_large', message: 'Translation pack is larger than 200 KB.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(real, 'utf8'));
  } catch {
    return { ok: false, code: 'bad_input', message: 'Translation pack is not valid JSON.' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'bad_input', message: 'Translation pack must be a flat JSON object.' };
  }

  const keys = Object.keys(parsed);
  if (keys.length > MAX_KEYS) {
    return { ok: false, code: 'bad_input', message: 'Translation pack has too many keys.' };
  }

  const prefix = `${name}.`;
  /** @type {Record<string, string>} */
  const strings = {};
  for (const key of keys) {
    if (!KEY_PATTERN.test(key)) {
      return { ok: false, code: 'bad_input', message: `Key "${key}" does not match the key pattern.` };
    }
    if (!key.startsWith(prefix)) {
      return { ok: false, code: 'bad_input', message: `Key "${key}" must start with "${prefix}".` };
    }
    const value = parsed[key];
    if (typeof value !== 'string') {
      return { ok: false, code: 'bad_input', message: `Value for "${key}" must be a string.` };
    }
    if (value.includes('<')) {
      return { ok: false, code: 'bad_input', message: `Value for "${key}" must not contain markup.` };
    }
    strings[key] = value;
  }

  return { ok: true, strings: Object.freeze(strings) };
}

export const RESERVED_CORE_NAMESPACES = RESERVED;
export const PACK_MAX_BYTES = MAX_BYTES;
export const PACK_MAX_KEYS = MAX_KEYS;
