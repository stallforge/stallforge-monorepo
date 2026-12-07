import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
  network: { domains: string[] };
  slots: Array<{ slot: string; mode: string; scope_value?: string }>;
  settings: Array<{ key: string; type: string; default?: unknown }>;
  routes?: Array<{ handler: string }>;
  jobs?: Array<{ handler: string }>;
  services?: Array<{ handler: string }>;
};

test('the entry exports activate and every handler the manifest names', async () => {
  const entry = (await import('../src/index.ts')) as {
    default: { activate: unknown };
    handlers: Record<string, unknown>;
  };
  assert.equal(typeof entry.default.activate, 'function');
  const named = [...(manifest.routes ?? []), ...(manifest.jobs ?? []), ...(manifest.services ?? [])].map(
    (item) => item.handler,
  );
  for (const name of [...named, 'describe', 'send', 'getStatus']) {
    assert.equal(typeof entry.handlers[name], 'function', `handler ${name} is not exported`);
  }
});

test('one network domain, one exclusive email claim, one secret without a default, no dotted keys', () => {
  assert.deepEqual(manifest.network.domains, ['api.resend.com']);
  assert.deepEqual(manifest.slots, [{ slot: 'notification', mode: 'exclusive', scope_value: 'email' }]);
  const secrets = manifest.settings.filter((setting) => setting.type === 'secret');
  assert.equal(secrets.length, 1);
  assert.equal(secrets[0]?.default, undefined);
  assert.ok(manifest.settings.every((setting) => !setting.key.includes('.')));
});
