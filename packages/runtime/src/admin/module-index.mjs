// Which plugin modules may be served, and under which hash. Built from enabled plugins that are allowed to ship admin code.
import crypto from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';
import { checkModuleEntry, isHash } from '#contracts/admin/module-contract';

export const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** official and reviewed plugins are eligible. An unreviewed plugin is eligible only while the setting that allows them is on. */
export const mayShipModules = (plugin, allowUnreviewed) =>
  plugin.enabled === true &&
  (plugin.trust === 'official' ||
    plugin.trust === 'reviewed' ||
    (plugin.trust === 'unreviewed' && allowUnreviewed === true));

const inside = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/**
 * One pass over the declared module entries of one plugin. Returns the files that passed and a problem for every one that did not.
 * `fs` is injected so a test can use real temporary files or fakes.
 */
export function indexPlugin(plugin, { maxBytes, fs = nodeFs }) {
  const found = [];
  const problems = [];
  const seen = new Set();
  const root = fs.realpathSync(plugin.dir);
  for (const entry of (plugin.manifest.admin ?? []).filter(
    (item) => typeof item === 'object' && item !== null && 'module' in item,
  )) {
    const bad = (code, message) => problems.push({ plugin: plugin.name, id: String(entry.id), code, message });
    for (const problem of checkModuleEntry(entry)) bad(problem.code, problem.message);
    if (seen.has(entry.id)) bad('module_duplicate_id', `The module id ${entry.id} is declared twice.`);
    seen.add(entry.id);
    if (problems.some((p) => p.id === String(entry.id))) continue;
    let real;
    try {
      real = fs.realpathSync(path.join(root, entry.module));
    } catch {
      bad('module_missing', `The module file ${entry.module} does not exist.`);
      continue;
    }
    if (!inside(root, real)) {
      bad('module_outside_bundle', `The module file ${entry.module} resolves outside the plugin folder.`);
      continue;
    }
    const bytes = fs.readFileSync(real);
    if (bytes.length > maxBytes) {
      bad('module_too_large', `The module file ${entry.module} is ${bytes.length} bytes; the limit is ${maxBytes}.`);
      continue;
    }
    const hash = sha256Hex(bytes);
    if (entry.sha256 !== undefined && entry.sha256 !== hash) {
      bad('module_hash_mismatch', `The module file ${entry.module} does not match the declared sha256.`);
      continue;
    }
    // The route answers with text, so the bytes must survive a round trip through UTF-8 unchanged.
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) {
      bad('module_not_esm', `The module file ${entry.module} is not valid UTF-8 text.`);
      continue;
    }
    found.push({ plugin: plugin.name, id: entry.id, hash, size: bytes.length, file: real, root });
  }
  return { found, problems };
}

/**
 * The index the route reads. `getPlugins()` returns the current plugin records, so a disable or a hot activation takes effect
 * on the next request without a rebuild; `rebuild()` recomputes hashes after files change.
 */
export function createModuleIndex({ getPlugins, getAllowUnreviewed, maxBytes, fs = nodeFs }) {
  let entries = new Map();
  let problems = [];
  const rebuild = () => {
    const next = new Map();
    const all = [];
    for (const plugin of getPlugins()) {
      if (!mayShipModules(plugin, getAllowUnreviewed())) continue;
      const result = indexPlugin(plugin, { maxBytes, fs });
      for (const item of result.found) next.set(`${item.plugin}/${item.hash}`, item);
      all.push(...result.problems);
    }
    entries = next;
    problems = all;
    return { count: next.size, problems: all };
  };
  return {
    rebuild,
    problems: () => problems,
    /** Null unless the plugin is enabled and eligible right now and holds exactly this hash. */
    find(pluginName, hash) {
      if (!isHash(hash)) return null;
      const item = entries.get(`${pluginName}/${hash}`);
      if (item === undefined) return null;
      const plugin = getPlugins().find((p) => p.name === pluginName);
      return plugin !== undefined && mayShipModules(plugin, getAllowUnreviewed()) ? item : null;
    },
    /** What navigation contributions carry for a module entry. */
    describe(pluginName, id) {
      for (const item of entries.values()) {
        if (item.plugin === pluginName && item.id === id) return { sha256: item.hash, size: item.size };
      }
      return null;
    },
  };
}
