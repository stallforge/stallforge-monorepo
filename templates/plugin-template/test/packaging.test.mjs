import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN = [/^\.cursor\//, /^\.trail\//, /(^|\/)\.env(\.|$)/, /(^|\/)master\.key/];

function packedPaths() {
  const out = execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    {
      cwd: root,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    },
  );
  const parsed = JSON.parse(out);
  const entry = Array.isArray(parsed) ? parsed[0] : parsed[Object.keys(parsed)[0]];
  return entry.files.map((f) => f.path);
}

test('the packed file list holds no editor rules, trail notes, environment files or master key', () => {
  const paths = packedPaths();
  assert.ok(paths.length > 0);
  assert.deepEqual(
    paths.filter((p) => FORBIDDEN.some((re) => re.test(p))),
    [],
  );
});
