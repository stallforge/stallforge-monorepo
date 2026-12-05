// Shared by the route check and the boundary check: list source files, read them without comments, parse --root.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function listSourceFiles(root, folder) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`);
      else if (entry.name.endsWith('.mjs')) found.push(`${dir}/${entry.name}`);
    }
  };
  walk(folder);
  return found.sort();
}
export const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
export const readStripped = (root, file) => stripComments(readFileSync(path.join(root, file), 'utf8'));
export const parseRoot = (argv) => path.resolve(argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : '.');
