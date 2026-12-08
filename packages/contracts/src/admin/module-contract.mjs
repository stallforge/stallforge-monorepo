// The admin module contract: a module is an ES module whose default export has `mount(container, host)`.
// `mount` may return `{ unmount }` (or a promise of it). The host is frozen, asynchronous and serializable.
export const CONTRACT_VERSION = 1;

export const ERROR_CODES = Object.freeze([
  'module_missing',
  'module_outside_bundle',
  'module_too_large',
  'module_hash_mismatch',
  'module_not_esm',
  'module_permission_missing',
  'module_duplicate_id',
]);

/** Every key the host carries, in one list, so a test can assert a module never receives anything else. */
export const HOST_KEYS = Object.freeze([
  'version',
  'plugin',
  'locale',
  'api',
  'session',
  'theme',
  't',
  'navigate',
  'announce',
  'setDirty',
]);
export const SESSION_KEYS = Object.freeze(['identityId', 'permissions']);

const ID = /^[a-z][a-z0-9-]{0,40}$/;
const PERMISSION = /^[a-z][a-z0-9_-]{0,63}:[a-z][a-z0-9_-]{0,63}$/;
const TITLE_KEY = /^[a-z][a-z0-9_.]{0,80}$/;
const HASH = /^[0-9a-f]{64}$/;
const FILE = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}\.m?js$/;

export const isHash = (value) => typeof value === 'string' && HASH.test(value);

/** Manifest-level checks for one `admin[]` module entry. Reads no file. Returns a list of { code, message }. */
export function checkModuleEntry(entry) {
  const problems = [];
  const add = (code, message) => problems.push({ code, message });
  if (typeof entry !== 'object' || entry === null) {
    return [{ code: 'module_missing', message: 'The entry is not an object.' }];
  }
  if (typeof entry.module !== 'string' || entry.module === '') {
    add('module_missing', 'The entry names no module file.');
  } else if (!FILE.test(entry.module)) {
    add(
      'module_outside_bundle',
      `The module path ${JSON.stringify(entry.module).slice(0, 80)} must be a relative .js or .mjs path inside the plugin.`,
    );
  }
  if (typeof entry.permission !== 'string' || !PERMISSION.test(entry.permission)) {
    add('module_permission_missing', 'The entry needs a permission such as orders:read.');
  }
  if (typeof entry.id !== 'string' || !ID.test(entry.id)) {
    add('module_missing', 'The entry id must be lower case letters, digits and hyphens.');
  }
  if (entry.title_key !== undefined && (typeof entry.title_key !== 'string' || !TITLE_KEY.test(entry.title_key))) {
    add('module_missing', 'The title key is not valid.');
  }
  if (entry.sha256 !== undefined && !isHash(entry.sha256)) {
    add('module_hash_mismatch', 'The declared sha256 must be 64 lower case hex characters.');
  }
  return problems;
}

/** What the loader checks on the imported namespace before it calls anything. */
export function checkModuleExport(namespace) {
  const value = namespace?.default;
  if (typeof value !== 'object' || value === null || typeof value.mount !== 'function') {
    return { ok: false, message: 'The module must export default { mount(container, host) }.' };
  }
  return { ok: true };
}

/** What `mount` returned: nothing, or an object with an `unmount` function. Anything else is a shape error. */
export function checkMounted(result) {
  if (result === undefined || result === null) return { ok: true, unmount: null };
  if (typeof result === 'object' && typeof result.unmount === 'function') {
    return { ok: true, unmount: result.unmount.bind(result) };
  }
  return { ok: false, message: 'mount must return nothing or an object with unmount().' };
}
