import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));

test('the entry exports activate and every handler the manifest names', async () => {
  const mod = await import(pathToFileURL(path.join(dir, manifest.entry)).href);
  assert.equal(typeof mod.default?.activate, 'function');
  const named = [...(manifest.routes ?? []), ...(manifest.webhooks ?? []), ...(manifest.jobs ?? [])].map(
    (item: { handler: string }) => item.handler,
  );
  for (const name of named) assert.equal(typeof mod.handlers?.[name], 'function', `handler ${name} is not exported`);
});

test('the only network host is the Razorpay API, and only it may receive integer amounts', () => {
  assert.deepEqual(manifest.network, { domains: ['api.razorpay.com'], integer_amount_host: 'api.razorpay.com' });
  assert.equal(manifest.required, undefined);
  assert.deepEqual(manifest.slots, [{ slot: 'payment', mode: 'multi' }]);
});
