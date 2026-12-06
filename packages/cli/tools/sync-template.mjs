// Keeps the template folder inside this package equal to the template source it mirrors, because a published
// package cannot depend on a workspace-only folder. Usage: node tools/sync-template.mjs --check | --write
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// packages/cli -> templates/plugin-template
const sourceDir = (root) => path.join(root, '..', '..', 'templates', 'plugin-template');
const bundledDir = (root) => path.join(root, 'template');
// Only what the loader reads: its entry file and the template files.
const PARTS = ['src/index.mjs', 'templates'];

const filesOf = (base, relative) => {
  const full = path.join(base, relative);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [relative];
  return fs
    .readdirSync(full, { recursive: true })
    .map(String)
    .filter((entry) => fs.statSync(path.join(full, entry)).isFile())
    .map((entry) => path.join(relative, entry))
    .sort();
};

const listAll = (base) => PARTS.flatMap((part) => filesOf(base, part)).map((file) => file.split(path.sep).join('/'));

export function expectedFiles(root = ROOT) {
  const source = sourceDir(root);
  return Object.fromEntries(listAll(source).map((file) => [file, fs.readFileSync(path.join(source, file))]));
}

export function differences(root = ROOT) {
  const expected = expectedFiles(root);
  const target = bundledDir(root);
  const missingOrChanged = Object.entries(expected)
    .filter(([file, data]) => {
      const bundled = path.join(target, file);
      return !fs.existsSync(bundled) || !fs.readFileSync(bundled).equals(data);
    })
    .map(([file]) => file);
  const extra = listAll(target).filter((file) => !(file in expected));
  return [...missingOrChanged, ...extra].sort();
}

export function writeFiles(root = ROOT) {
  const target = bundledDir(root);
  fs.rmSync(target, { recursive: true, force: true });
  for (const [file, data] of Object.entries(expectedFiles(root))) {
    const out = path.join(target, file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    writeFiles();
    console.log('bundled template written');
  } else {
    const changed = differences();
    for (const file of changed) console.error(`out of date: template/${file}`);
    if (changed.length > 0) console.error('run: npm run templates:write (in packages/cli)');
    process.exitCode = changed.length > 0 ? 1 : 0;
  }
}
