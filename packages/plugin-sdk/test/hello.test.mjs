import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPlugin, unloadPlugin } from '../src/loader.mjs';
import { createFixture } from '../src/testkit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '../fixtures/hello');
const contractsFixture = path.join(here, '../../contracts/fixtures/plugins/hello/plugin.json');

test('the hello manifest equals the contracts fixture', () => {
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')),
    JSON.parse(fs.readFileSync(contractsFixture, 'utf8')),
  );
});

test('hello subscribes to ping and emits pong through the loopback transport', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  assert.deepEqual(await fixture.host.emitExternal('ping', { n: 7 }), { delivered: 1 });
  const pong = fixture.host.emitted.find((event) => event.name === 'pong');
  assert.deepEqual(pong.payload, { n: 7 });
  assert.equal(fixture.host.audit.length, 0);
  assert.ok(fixture.transport.stats.calls >= 2);
  assert.equal((await unloadPlugin(loaded, fixture.host)).state, 'disposed');
});

test('hello cannot use an area it did not declare', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir, ...fixture });
  await assert.rejects(
    () => loaded.plugin.sdk.network.fetch('https://example.invalid'),
    (error) => error.code === 'capability_denied',
  );
  assert.equal(fixture.host.audit.filter((row) => row.action === 'capability_denied').length, 1);
});
