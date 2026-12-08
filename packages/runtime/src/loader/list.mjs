// The configured plugin list: a JSON array of { name, dir, enabled, trust } in the data folder.
import fs from 'node:fs';
import path from 'node:path';

export const TRUST_VALUES = Object.freeze(['official', 'reviewed', 'unreviewed']);
const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const KEYS = ['name', 'dir', 'enabled', 'trust'];

const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};
const real = (target) => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

/**
 * A missing file is an empty list. An entry with a problem is reported and left out of `entries`.
 * @param {string} file
 * @param {{ pluginsDir: string, imageDir?: string | null }} options
 */
export function readPluginList(file, { pluginsDir, imageDir = null }) {
  const problems = [];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const err = /** @type {{ code?: string, message?: string }} */ (error);
    if (err.code === 'ENOENT') return { entries: [], problems, fatal: false };
    return {
      entries: [],
      problems: [
        {
          plugin: null,
          message: `the plugin list ${path.basename(file)} cannot be read: ${err.message}`,
        },
      ],
      fatal: true,
    };
  }
  if (!Array.isArray(data))
    return {
      entries: [],
      problems: [{ plugin: null, message: 'the plugin list must be a JSON array of entries' }],
      fatal: true,
    };
  const roots = [{ root: path.resolve(pluginsDir), real: real(pluginsDir), source: 'data' }];
  if (imageDir) roots.push({ root: path.resolve(imageDir), real: real(imageDir), source: 'image' });
  const seen = new Set();
  const entries = [];
  data.forEach((raw, index) => {
    const label = typeof raw?.name === 'string' && NAME.test(raw.name) ? raw.name : null;
    const bad = (message) => {
      problems.push({
        plugin: label,
        message: `${label ? `plugin ${label}` : `plugin list entry ${index}`}: ${message}`,
      });
    };
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      bad('the entry must be an object');
      return;
    }
    const extra = Object.keys(raw).filter((key) => !KEYS.includes(key));
    if (extra.length > 0) {
      bad(`unknown keys ${extra.join(', ')}`);
      return;
    }
    if (label === null) {
      bad('name must match [a-z][a-z0-9-]{0,62}');
      return;
    }
    if (seen.has(label)) {
      bad('the name is listed twice');
      return;
    }
    if (typeof raw.dir !== 'string' || raw.dir === '') {
      bad('dir must be a non-empty string');
      return;
    }
    if (typeof raw.enabled !== 'boolean') {
      bad('enabled must be true or false');
      return;
    }
    if (!TRUST_VALUES.includes(raw.trust)) {
      bad('trust must be official, reviewed or unreviewed');
      return;
    }
    const resolved = path.resolve(roots[0].root, raw.dir);
    const owner = roots.find((item) => inside(item.root, resolved) && inside(item.real, real(resolved)));
    if (owner === undefined) {
      bad('dir must be a folder inside the plugins folder or the image plugin folder');
      return;
    }
    seen.add(label);
    entries.push({
      name: label,
      dir: resolved,
      rawDir: raw.dir,
      enabled: raw.enabled,
      trust: raw.trust,
      source: owner.source,
    });
  });
  return { entries, problems, fatal: false };
}

/** Changes or removes (change null) one raw entry and replaces the file atomically. Other raw entries stay as they are. */
export function updatePluginList(file, name, change) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const index = raw.findIndex((item) => item?.name === name);
  if (index === -1) return false;
  if (change === null) raw.splice(index, 1);
  else raw[index] = { ...raw[index], ...change };
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return true;
}

/** Adds one raw entry atomically. Throws when the name exists or the entry is malformed; leaves the file intact. */
export function addPluginListEntry(file, entry) {
  for (const key of KEYS) if (!(key in entry)) throw new TypeError(`plugin list entry needs ${key}`);
  if (!NAME.test(entry.name) || !TRUST_VALUES.includes(entry.trust) || typeof entry.enabled !== 'boolean') {
    throw new TypeError('plugin list entry is malformed');
  }
  let raw = [];
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const err = /** @type {{ code?: string }} */ (error);
    if (err.code !== 'ENOENT') throw error;
  }
  if (!Array.isArray(raw)) throw new TypeError('the plugin list must be a JSON array of entries');
  if (raw.some((item) => item?.name === entry.name)) throw new TypeError(`plugin ${entry.name} is already in the list`);
  raw.push({ name: entry.name, dir: entry.dir, enabled: entry.enabled, trust: entry.trust });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return true;
}
