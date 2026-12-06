import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const runtimeRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const monorepoRoot = join(runtimeRoot, '../..');

test('Dockerfile copy and install lines name no docs folder and no vitepress', () => {
  const dockerfile = readFileSync(join(runtimeRoot, 'Dockerfile'), 'utf8');
  const copyAndInstall = dockerfile
    .split(/\r?\n/)
    .filter((line) => /^\s*(COPY|RUN\s+npm\b)/i.test(line))
    .join('\n');
  assert.doesNotMatch(copyAndInstall, /\bdocs\b/);
  assert.doesNotMatch(copyAndInstall, /vitepress/i);
});

test('runtime production dependency closure contains no vitepress', () => {
  const runtimeName = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8')).name;
  const result = spawnSync('npm', ['ls', 'vitepress', '--omit=dev', '--all', '--json', '-w', runtimeName], {
    cwd: monorepoRoot,
    encoding: 'utf8',
  });
  // npm ls exits 1 when the package is absent; that is the expected outcome.
  assert.ok(result.status === 0 || result.status === 1, `unexpected npm ls status ${result.status}`);
  const payload = JSON.parse(result.stdout || '{}');
  const blob = JSON.stringify(payload);
  assert.equal(blob.includes('vitepress'), false, 'vitepress must not appear in the runtime production closure');
});
