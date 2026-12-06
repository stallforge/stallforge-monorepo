import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPLATES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');

export function templatesRoot() {
  return TEMPLATES_ROOT;
}

export const COMMON = '_common';
export const PLACEHOLDERS = Object.freeze([
  'PLUGIN_NAME',
  'LICENSE',
  'SDK_PACKAGE',
  'SDK_RANGE',
  'CLI_PACKAGE',
  'CLI_RANGE',
  'CLI_NAME',
]);

export function listTemplates() {
  return fs
    .readdirSync(TEMPLATES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .sort();
}

// A template file ends in .tpl so lint and type checks of this repository skip it; gitignore gets its dot back
// (a package manager drops files named .gitignore from published packages).
export function outputName(relative) {
  const parts = relative.split(path.sep).join('/').split('/');
  let base = parts.pop() ?? '';
  if (base.endsWith('.tpl')) base = base.slice(0, -4);
  if (base === 'gitignore') base = '.gitignore';
  return [...parts, base].join('/');
}

const filesOf = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true })
        .map(String)
        .filter((relative) => fs.statSync(path.join(dir, relative)).isFile())
        .sort()
    : [];

export function templateFiles(name) {
  const known = listTemplates();
  if (!known.includes(name)) throw new Error(`unknown template "${name}"; available: ${known.join(', ')}`);
  const merged = new Map();
  for (const folder of [COMMON, name]) {
    for (const relative of filesOf(path.join(TEMPLATES_ROOT, folder))) {
      merged.set(outputName(relative), fs.readFileSync(path.join(TEMPLATES_ROOT, folder, relative), 'utf8'));
    }
  }
  return [...merged]
    .map(([file, text]) => ({ path: file, text }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function renderTemplate(text, values) {
  return text.replace(/__([A-Z][A-Z_]*[A-Z])__/g, (whole, key) => {
    if (!PLACEHOLDERS.includes(key)) throw new Error(`unknown placeholder ${whole}`);
    if (typeof values[key] !== 'string') throw new Error(`no value for placeholder ${whole}`);
    return values[key];
  });
}
