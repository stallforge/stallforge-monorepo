import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scan } from '../../design-tokens/tools/check-logical-css.mjs';

const adminRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tokensRoot = path.resolve(adminRoot, '../design-tokens');

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(css|tsx)$/.test(entry.name)) yield full;
  }
}

test('admin src and design-tokens use logical properties only', () => {
  const files = [...walk(path.join(adminRoot, 'src')), ...walk(tokensRoot)].map((file) => ({
    path: file,
    text: fs.readFileSync(file, 'utf8'),
  }));
  const findings = scan(files);
  assert.deepEqual(findings, [], findings.map((f) => `${f.file}:${f.line} ${f.rule}`).join('\n'));
});
