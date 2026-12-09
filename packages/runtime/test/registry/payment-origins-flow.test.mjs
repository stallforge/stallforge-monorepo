import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { newKey } from '../../src/tenancy/store-resolve.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ORIGIN = 'https://shop.example';
const ROUTE_KEY = 'core:payment-origins';
const DECLARED = {
  script: ['https://js.pay.example'],
  frame: ['https://3ds.pay.example'],
  connect: ['https://api.pay.example'],
};
const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

async function publishableKey(h) {
  await h.kernel.store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    't1',
    'One',
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
  await h.kernel.store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
    's1',
    't1',
    's1',
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
  const store = { id: 's1', tenant_id: 't1' };
  const { key, hash, prefix } = newKey();
  await h.kernel.store.run(
    'INSERT INTO publishable_keys (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      `k-${prefix}`,
      store.tenant_id,
      store.id,
      hash,
      prefix,
      JSON.stringify([ORIGIN]),
      JSON.stringify([ROUTE_KEY]),
      'active',
      '2026-01-01T00:00:00.000Z',
    ],
  );
  return key;
}

test('origins a payment plugin declares reach the store route in the matching directives', async (t) => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-origins-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'pay-example', {
    manifest: { type: 'example', version: '1.0.0', capabilities: [], payment_origins: DECLARED, ...ROUTED },
    source: pluginSource('pay-example'),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed: true, summary: 'pay-example summary' });

  const now = new Date();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [entry],
    blobs,
    now,
    issued_at: new Date(now.getTime() - 2 * 86400_000).toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: new Date(now.getTime() - 2 * 86400_000).toISOString(),
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
  });
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal((await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).status, 200);

  const reviewRes = await h.call('GET', `/api/registry/review/official/${entry.name}/${entry.version}`, {
    token: admin.token,
  });
  const review = await reviewRes.json();
  assert.equal(reviewRes.status, 200, JSON.stringify(review));
  assert.deepEqual(review.payment_origins, DECLARED);

  const installed = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  assert.equal(installed.status, 200, await installed.text());

  const key = await publishableKey(h);
  const ask = async () => {
    const res = await h.call('GET', '/store/payment-origins', {
      headers: { origin: ORIGIN, 'x-publishable-key': key },
    });
    return { status: res.status, json: await res.json() };
  };

  const live = await ask();
  assert.equal(live.status, 200, JSON.stringify(live.json));
  assert.equal(live.json.items.length, 1);
  assert.equal(live.json.items[0].plugin, entry.name);
  assert.deepEqual(live.json.items[0].script_src, DECLARED.script);
  assert.deepEqual(live.json.items[0].frame_src, DECLARED.frame);
  assert.deepEqual(live.json.items[0].connect_src, DECLARED.connect);
  assert.deepEqual(live.json.combined.script_src, DECLARED.script);
  assert.deepEqual(live.json.combined.frame_src, DECLARED.frame);
  assert.deepEqual(live.json.combined.connect_src, DECLARED.connect);
  for (const directive of ['img_src', 'style_src', 'font_src']) {
    assert.deepEqual(live.json.items[0][directive], []);
    assert.deepEqual(live.json.combined[directive], []);
  }

  const off = await h.call('POST', `/api/plugins/${entry.name}/deactivate`, { token: admin.token });
  assert.equal(off.status, 200, await off.text());
  const gone = await ask();
  assert.equal(gone.status, 200, JSON.stringify(gone.json));
  assert.deepEqual(gone.json.items, []);
});
