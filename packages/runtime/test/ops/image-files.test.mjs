import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareVersions } from '../../src/runtime/node-policy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('the Dockerfile pins the Node 26 slim image by patch and digest, installs from the lock file without scripts, drops root and has a health check', () => {
  const text = read('Dockerfile');
  assert.ok(!text.includes('__'), 'a placeholder is still in the file');
  const froms = text.split('\n').filter((item) => item.startsWith('FROM '));
  assert.equal(froms.length, 2);
  for (const item of froms) assert.match(item, /^FROM node:26\.\d+\.\d+-slim@sha256:[0-9a-f]{64}( AS \w+)?$/);
  assert.equal(froms[0].split(' ')[1], froms[1].split(' ')[1]);
  assert.ok(compareVersions(/node:(\d+\.\d+\.\d+)-slim/.exec(froms[0])[1], '26.13.0') >= 0);
  assert.match(text, /npm ci --omit=dev --ignore-scripts/);
  assert.match(text, /^USER node$/m);
  assert.match(text, /^HEALTHCHECK .*src\/ops\/healthcheck\.mjs/m);
  assert.match(text, /^ENTRYPOINT \["node", "src\/container\.mjs"\]$/m);
  assert.match(text, /^VOLUME \["\/data"\]$/m);
  assert.ok(!/^ENV .*(KEY|SECRET|PASSWORD|TOKEN)/im.test(text));
  assert.ok(!/:latest|COPY .*\.env/.test(text));
});

test('the compose file is plain: app plus optional worker/postgres/pooler, read-only root, loopback port, graceful stop, no privilege, no orchestrator or vendor part', () => {
  const text = read('compose.yaml');
  for (const needle of [
    'read_only: true',
    '127.0.0.1:',
    'stop_grace_period: 30s',
    'cap_drop',
    'no-new-privileges:true',
    'pull_policy: never',
  ])
    assert.ok(text.includes(needle), needle);
  const allowed = new Set(['  app:', '  worker:', '  postgres:', '  pooler:', '  data:', '  pgdata:']);
  assert.equal((text.match(/^ {2}[a-z]+:$/gm) ?? []).filter((item) => !allowed.has(item)).length, 0);
  assert.match(text, /^ {2}worker:$/m);
  assert.match(text, /profiles:\n {6}- worker/);
  assert.match(text, /^ {2}postgres:$/m);
  assert.match(text, /^ {2}pooler:$/m);

  for (const bad of ['privileged', 'network_mode', 'docker.sock', 'deploy:', 'swarm', 'kubernetes'])
    assert.ok(!text.includes(bad), bad);
  // App and worker take settings from a mounted env file; postgres uses _FILE secrets only.
  assert.ok(!/PASSWORD=[^\s$#\n]+/.test(text));
});

test('the container document names the build step, the single compose command, the token line and the limits', () => {
  const text = read('docs/container.md');
  for (const needle of [
    'npm run image:build',
    'docker compose up',
    'setup_required',
    'env-example',
    'doctor',
    'read-only',
    'unhealthy',
  ])
    assert.ok(text.includes(needle), needle);
});
