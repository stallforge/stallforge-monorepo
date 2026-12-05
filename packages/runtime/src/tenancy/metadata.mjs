import { TenancyError } from './scope.mjs';

const MAX_BYTES = 16 * 1024;
const PLUGIN = /^[A-Za-z0-9_-]{1,64}$/;

function isPlain(value, depth = 0) {
  if (depth > 20) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isPlain(item, depth + 1));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    if (Object.hasOwn(value, '__proto__')) return false;
    return Object.values(value).every((item) => isPlain(item, depth + 1));
  }
  return false;
}

/** Validates and returns a copy of plugin metadata. Only the caller's own key may be present or changed. */
export function checkMetadata(plugin, value) {
  if (typeof plugin !== 'string' || !PLUGIN.test(plugin))
    throw new TenancyError('bad_metadata', 'plugin must be an id', { reason: 'bad_plugin' });
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new TenancyError('bad_metadata', 'metadata must be an object', { reason: 'not_object' });
  if (Object.hasOwn(value, '__proto__'))
    throw new TenancyError('bad_metadata', 'metadata must not use __proto__', { reason: 'proto' });
  for (const key of Object.keys(value)) {
    if (!PLUGIN.test(key))
      throw new TenancyError('bad_metadata', `metadata key "${key}" is not a plugin name`, { reason: 'bad_key' });
    if (key !== plugin)
      throw new TenancyError('bad_metadata', 'a plugin may only write its own metadata key', {
        reason: 'foreign_key',
        key,
      });
    if (!isPlain(value[key]))
      throw new TenancyError('bad_metadata', 'metadata values must be plain JSON', { reason: 'not_plain', key });
  }
  const copy = structuredClone(value);
  const bytes = Buffer.byteLength(JSON.stringify(copy));
  if (bytes > MAX_BYTES)
    throw new TenancyError('bad_metadata', 'metadata is larger than 16 KiB', { reason: 'too_large', bytes });
  return copy;
}
