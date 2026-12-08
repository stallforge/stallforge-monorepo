#!/usr/bin/env node
/**
 * Rolldown leaves `require("react")` (etc.) for CJS deps that touch import-map
 * externals. Browsers have no require; rewrite each dist JS chunk that contains
 * the Rolldown external-require helper so a lexical require maps onto the ESM
 * namespaces already imported at the top of the file.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTERNAL = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'admin-kit'];
const MARKER = 'Calling `require` for "';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'dist');

function listJs(dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listJs(full));
    else if (name.endsWith('.js')) out.push(full);
  }
  return out;
}

function inject(code) {
  if (!code.includes(MARKER) || code.includes('__cjs_ext_0')) return null;
  const imports = EXTERNAL.map((id, i) => `import * as __cjs_ext_${i} from ${JSON.stringify(id)};`).join('\n');
  const cases = EXTERNAL.map(
    (id, i) => `    case ${JSON.stringify(id)}: return __cjs_ext_${i}.default ?? __cjs_ext_${i};`,
  ).join('\n');
  const requireDecl = `const require = (id) => {
  switch (id) {
${cases}
    default: throw new Error("require: unknown module " + id);
  }
};
`;
  // Prefer inserting after the trailing import block (imports may follow a preamble).
  const importBlock = code.match(/import\s[\s\S]*?;(?:\r?\nimport\s[\s\S]*?;)*/);
  if (importBlock && importBlock.index !== undefined) {
    const end = importBlock.index + importBlock[0].length;
    return `${code.slice(0, end)}\n${imports}\n${requireDecl}${code.slice(end)}`;
  }
  return `${imports}\n${requireDecl}${code}`;
}

let changed = 0;
for (const file of listJs(distDir)) {
  const before = readFileSync(file, 'utf8');
  const next = inject(before);
  if (next === null) continue;
  writeFileSync(file, next);
  changed += 1;
}

process.stdout.write(`cjs-require-externals: rewrote ${changed} file(s)\n`);
