// Validation of the admin modules a plugin declares. Shared by the runtime loader and the CLI validate command.
import { createHash } from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';
import { MODULE_BYTES } from './limits.mjs';
import { checkModuleEntry } from './module-contract.mjs';

const COMMONJS =
  /(^|\n)\s*(?:module\.exports\s*=|exports\.[A-Za-z_$][\w$]*\s*=|(?:const|let|var)\s+[^=\n]+=\s*require\()/;
const HAS_EXPORT = /(^|\n)\s*export\s/;

export function looksLikeEsm(text) {
  return HAS_EXPORT.test(text) && !COMMONJS.test(text);
}

const inside = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** Returns a list of { id, code, message }. Empty means every declared module passed. */
export function validateAdminModules({ manifest, dir, maxBytes = MODULE_BYTES, fs = nodeFs }) {
  const out = [];
  const seen = new Set();
  let root;
  try {
    root = fs.realpathSync(dir);
  } catch {
    return [{ id: '', code: 'module_missing', message: 'The plugin folder does not exist.' }];
  }
  for (const entry of (manifest.admin ?? []).filter(
    (item) => typeof item === 'object' && item !== null && 'module' in item,
  )) {
    const id = String(entry.id ?? '');
    const before = out.length;
    const bad = (code, message) => out.push({ id, code, message });
    for (const problem of checkModuleEntry(entry)) bad(problem.code, problem.message);
    if (seen.has(entry.id)) bad('module_duplicate_id', `The module id ${entry.id} is declared twice.`);
    seen.add(entry.id);
    if (out.length > before) continue;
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
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (entry.sha256 !== undefined && entry.sha256 !== hash) {
      bad('module_hash_mismatch', `The module file ${entry.module} does not match the declared sha256.`);
      continue;
    }
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) {
      bad('module_not_esm', `The module file ${entry.module} is not valid UTF-8 text.`);
      continue;
    }
    if (!looksLikeEsm(bytes.toString('utf8'))) {
      bad('module_not_esm', `The module file for ${id} is not an ES module with an export.`);
    }
  }
  return out;
}

/** One line per problem for the plugin validation command: the code, the file and the cap where it applies. */
export function describeProblems(problems, maxBytes = MODULE_BYTES) {
  return problems.map(
    (p) => `${p.id}: ${p.code}: ${p.message}${p.code === 'module_too_large' ? ` (limit ${maxBytes} bytes)` : ''}`,
  );
}
