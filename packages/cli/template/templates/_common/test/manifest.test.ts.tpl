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
  const named = [...(manifest.routes ?? []), ...(manifest.webhooks ?? []), ...(manifest.jobs ?? [])].map((item) => item.handler);
  for (const name of named) assert.equal(typeof mod.handlers?.[name], 'function', `handler ${name} is not exported`);
});
