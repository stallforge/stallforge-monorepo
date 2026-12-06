// Response allow-list: a JSON file { "allow": [paths] } cuts a handler's JSON answer down to the named fields.
// A path is dotted names; `[]` after a name means each element of that array, and a path may start with `[]` for a
// top-level array. Naming an object or an array keeps its whole subtree. Anything not named is removed.
import fs from 'node:fs';

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PATHS = 500;

function fail(label, why) {
  return Object.assign(new Error(`${label}: ${why}`), { code: 'manifest_invalid' });
}

const node = () => ({ all: false, children: new Map(), each: null });

function insert(root, path, label) {
  if (typeof path !== 'string' || path === '') throw fail(label, 'every allow-list entry must be a non-empty path');
  const segments = path.split('.');
  let at = root;
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    let name = segment;
    let each = 0;
    while (name.endsWith('[]')) {
      name = name.slice(0, -2);
      each += 1;
    }
    if (each > 1) throw fail(label, `"${path}": nested [] without a field in between is not supported`);
    if (name === '' && !(index === 0 && each === 1)) throw fail(label, `"${path}" is not a valid path`);
    if (name !== '') {
      if (!NAME.test(name) || UNSAFE.has(name)) throw fail(label, `"${path}" has an invalid name`);
      if (at.each !== null) throw fail(label, `"${path}" conflicts with an array entry on the same field`);
      if (!at.children.has(name)) at.children.set(name, node());
      at = at.children.get(name);
    }
    if (each === 1) {
      if (at.children.size > 0 || at.all) throw fail(label, `"${path}" conflicts with an entry on the same field`);
      // A bare `[]` (or a trailing `[]` with nothing after) would keep every element whole; require a field after it.
      if (last && name === '') throw fail(label, `"${path}" would allow everything; name a field after []`);
      at.each ??= node();
      at = at.each;
    }
    if (last) {
      if (at === root) throw fail(label, `"${path}" would allow everything; name a field after []`);
      if (at.all) throw fail(label, `"${path}" is listed twice`);
      if (at.children.size > 0 || at.each !== null) throw fail(label, `"${path}" overlaps a longer entry`);
      at.all = true;
    }
  });
}

function copy(value) {
  return structuredClone(value);
}

function cut(value, at) {
  if (at.all) return copy(value);
  if (Array.isArray(value)) {
    if (at.each === null) return undefined;
    const out = [];
    for (const item of value) {
      const kept = cut(item, at.each);
      // Scalars and nulls inside an array that names fields are dropped, never passed through.
      if (kept !== undefined) out.push(kept);
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    if (at.children.size === 0) return undefined;
    const out = {};
    for (const [name, child] of at.children) {
      if (!Object.hasOwn(value, name)) continue;
      const kept = cut(value[name], child);
      if (kept !== undefined) out[name] = kept;
    }
    return out;
  }
  return undefined;
}

export function parsePublicFields(text, label = 'public fields') {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw fail(label, 'is not valid JSON');
  }
  const allow = parsed !== null && typeof parsed === 'object' ? parsed.allow : undefined;
  if (!Array.isArray(allow) || allow.length === 0)
    throw fail(label, 'must be { "allow": [paths] } and name at least one field');
  if (allow.length > MAX_PATHS) throw fail(label, `names more than ${MAX_PATHS} fields`);
  const root = node();
  for (const path of allow) insert(root, path, label);
  return (value) => {
    if (value === null) return null;
    return cut(value, root);
  };
}

/** Reads the file once. The returned function is pure and never touches the file again. */
export function loadPublicFields(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw fail(filePath, 'cannot be read');
  }
  return parsePublicFields(text, filePath);
}

/** Applies a filter to a handler result of the layer's shape { status, headers, body }; only body is cut. */
export function filterResult(result, apply) {
  if (result === null || result === undefined || result.body === undefined) return result;
  return { ...result, body: apply(result.body) };
}
