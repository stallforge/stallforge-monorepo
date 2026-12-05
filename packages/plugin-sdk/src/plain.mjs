export class PlainDataError extends Error {
  constructor(path, reason) {
    super(`${path}: ${reason}`);
    this.name = 'PlainDataError';
    this.code = 'not_plain';
    this.details = { path };
  }
}

const MAX_DEPTH = 32;

function describe(value) {
  if (value === null) return 'null';
  if (typeof value !== 'object') return typeof value;
  return value.constructor?.name ?? 'object';
}

// Accepts null, booleans, finite numbers, strings, arrays of plain values and objects (prototype
// Object.prototype or null) whose values are plain, with no accessor properties, no symbol keys and no
// key named __proto__. Throws PlainDataError otherwise.
export function assertPlain(value, path = '$', ancestors = new Set(), depth = 0) {
  if (value === null) return;
  const kind = typeof value;
  if (kind === 'boolean' || kind === 'string') return;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new PlainDataError(path, 'number is not finite');
    return;
  }
  if (kind !== 'object') throw new PlainDataError(path, `${kind} is not plain data`);
  if (depth > MAX_DEPTH) throw new PlainDataError(path, 'nested too deeply');
  if (ancestors.has(value)) throw new PlainDataError(path, 'circular reference');
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value)) throw new PlainDataError(`${path}[${i}]`, 'sparse array hole');
      assertPlain(value[i], `${path}[${i}]`, ancestors, depth + 1);
    }
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new PlainDataError(path, `${describe(value)} is not a plain object`);
    }
    if (Object.getOwnPropertySymbols(value).length > 0)
      throw new PlainDataError(path, 'symbol keys are not plain data');
    for (const key of Object.keys(value)) {
      if (key === '__proto__') throw new PlainDataError(`${path}.${key}`, 'the key __proto__ is not allowed');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor.get || descriptor.set) throw new PlainDataError(`${path}.${key}`, 'accessor property');
      assertPlain(descriptor.value, `${path}.${key}`, ancestors, depth + 1);
    }
  }
  ancestors.delete(value);
}
