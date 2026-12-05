import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const text = fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8');

test('compose keeps app unchanged and adds a worker profile service', () => {
  assert.match(text, /^name: runtime$/m);
  assert.match(text, /^\s{2}app:/m);
  assert.match(text, /^\s{2}worker:/m);
  assert.match(text, /profiles:\s*\n\s*-\s*worker/m);
  assert.match(text, /command:\s*\n\s*-\s*worker/m);
  assert.match(text, /stop_grace_period:\s*30s/);
  assert.match(text, /restart:\s*unless-stopped/);
  assert.match(text, /cap_drop:\s*\n\s*-\s*ALL/m);
  assert.match(text, /no-new-privileges:true/);
  assert.match(text, /pull_policy:\s*never/);
  assert.match(text, /read_only:\s*true/);
  assert.match(text, /src\/ops\/healthcheck\.mjs/);
  assert.match(text, /^\s+-\s+worker$/m);
  assert.match(text, /image: \$\{RUNTIME_IMAGE:-runtime:local\}/);
  // Worker publishes no ports (stop at the next top-level service).
  const workerBlock = (text.split(/\n {2}worker:\n/)[1] ?? '').split(/\n {2}[a-zA-Z]/)[0] ?? '';
  assert.doesNotMatch(workerBlock, /^\s+ports:/m);
  // App still publishes loopback.
  assert.match(text, /127\.0\.0\.1:\$\{RUNTIME_PORT:-8080\}:8080/);
});
