// Fails when a plugin or template source imports anything outside the SDK and relative files.
// Usage: node scripts/check-plugin-imports.mjs --root <folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPluginImportViolations } from './lib/plugin-imports.mjs';

function parseRoot(argv) {
  const index = argv.indexOf('--root');
  if (index === -1 || !argv[index + 1]) throw new Error('usage: check-plugin-imports.mjs --root <folder>');
  return path.resolve(argv[index + 1]);
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const violations = findPluginImportViolations(root);
  for (const item of violations) {
    console.error(`${item.file}:${item.line}: plugin import ${item.specifier} is not allowed`);
  }
  if (violations.length > 0) process.exit(1);
  console.log(`plugin import check passed for ${root}`);
}
