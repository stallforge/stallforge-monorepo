import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cleanOrigin,
  collectPaymentOrigins,
  DIRECTIVES,
  MAX_COMBINED,
  MAX_PER_PLUGIN,
} from '../../src/http/payment-origins.mjs';
import { createPaymentOriginRoutes } from '../../src/http/payment-origins.routes.mjs';
import { createPublishableGate, FORBIDDEN_MESSAGE } from '../../src/http/publishable.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newKey } from '../../src/tenancy/store-resolve.mjs';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';
import { call, makeLayer } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const ORIGIN = 'https://shop.example';
const OTHER_ORIGIN = 'https://evil.example';
const ROUTE_KEY = 'core:payment-origins';

const emptyCombined = () => Object.fromEntries(DIRECTIVES.map((name) => [name, []]));

async function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-origins-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    't1',
    'One',
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
  await store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
    's1',
    't1',
    's1',
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
  const addKey = async ({ origins = [ORIGIN], routes = [] } = {}) => {
    const { key, hash, prefix } = newKey();
    await store.run(
      'INSERT INTO publishable_keys (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        `k-${prefix}`,
        't1',
        's1',
        hash,
        prefix,
        JSON.stringify(origins),
        JSON.stringify(routes),
        'active',
        '2026-01-01T00:00:00.000Z',
      ],
    );
    return key;
  };
  const gate = createPublishableGate({ store });
  return { store, gate, addKey };
}

function mount({ gate, activeManifests }) {
  const routes = createPaymentOriginRoutes(() => ({ gate, activeManifests }));
  return makeLayer(routes);
}

test('cleanOrigin accepts exact lower-case https origins and refuses everything else', () => {
  assert.equal(cleanOrigin('https://js.pay.example'), 'https://js.pay.example');
  assert.equal(cleanOrigin('https://js.pay.example:8443'), 'https://js.pay.example:8443');
  assert.equal(cleanOrigin('http://js.pay.example'), null);
  assert.equal(cleanOrigin('https://*.pay.example'), null);
  assert.equal(cleanOrigin('https://pay.example/x'), null);
  assert.equal(cleanOrigin('https://user@pay.example'), null);
  assert.equal(cleanOrigin('https://PAY.example'), null);
  assert.equal(cleanOrigin('https://pay.example:99999'), null);
  assert.equal(cleanOrigin('https://localhost'), null);
  assert.equal(cleanOrigin('https://127.0.0.1'), null);
  assert.equal(cleanOrigin(`https://${'a'.repeat(300)}.example`), null);
  assert.equal(cleanOrigin(null), null);
  assert.equal(cleanOrigin(12), null);
});

test('collectPaymentOrigins bounds, sorts, dedupes, and ignores malformed declarations', () => {
  const empty = collectPaymentOrigins([]);
  assert.deepEqual(empty, { items: [], combined: emptyCombined() });

  const malformed = collectPaymentOrigins([
    { name: 'bad-array', manifest: { payment_origins: [] } },
    { name: 'bad-null', manifest: { payment_origins: null } },
    { name: 'missing', manifest: {} },
    {
      name: 'only-junk',
      manifest: { payment_origins: { script_src: ['http://x.example', 'https://*.x.example'] } },
    },
  ]);
  assert.deepEqual(malformed, { items: [], combined: emptyCombined() });

  const one = collectPaymentOrigins([
    {
      name: 'pay-a',
      manifest: {
        payment_origins: {
          script_src: ['https://js.pay.example'],
          frame_src: ['https://3ds.pay.example', 'https://js.pay.example'],
          connect_src: ['https://api.pay.example'],
        },
      },
    },
  ]);
  assert.deepEqual(one.items, [
    {
      plugin: 'pay-a',
      script_src: ['https://js.pay.example'],
      frame_src: ['https://3ds.pay.example', 'https://js.pay.example'],
      connect_src: ['https://api.pay.example'],
      img_src: [],
      style_src: [],
      font_src: [],
    },
  ]);
  assert.deepEqual(one.combined.frame_src, ['https://3ds.pay.example', 'https://js.pay.example']);

  const two = collectPaymentOrigins([
    {
      name: 'pay-b',
      manifest: { payment_origins: { script_src: ['https://js.pay.example', 'https://b.pay.example'] } },
    },
    {
      name: 'pay-a',
      manifest: { payment_origins: { script_src: ['https://js.pay.example', 'https://a.pay.example'] } },
    },
  ]);
  assert.deepEqual(
    two.items.map((item) => item.plugin),
    ['pay-a', 'pay-b'],
  );
  assert.deepEqual(two.combined.script_src, [
    'https://a.pay.example',
    'https://b.pay.example',
    'https://js.pay.example',
  ]);

  const many = Array.from(
    { length: MAX_PER_PLUGIN + 5 },
    (_, i) => `https://h${String(i).padStart(2, '0')}.pay.example`,
  );
  const capped = collectPaymentOrigins([{ name: 'pay-cap', manifest: { payment_origins: { script_src: many } } }]);
  assert.equal(capped.items[0].script_src.length, MAX_PER_PLUGIN);
  assert.equal(capped.combined.script_src.length, MAX_PER_PLUGIN);

  const plugins = Array.from({ length: 6 }, (_, i) => ({
    name: `p${i}`,
    manifest: {
      payment_origins: {
        script_src: Array.from({ length: 20 }, (__, j) => `https://p${i}h${String(j).padStart(2, '0')}.pay.example`),
      },
    },
  }));
  const combinedCap = collectPaymentOrigins(plugins);
  assert.equal(combinedCap.combined.script_src.length, MAX_COMBINED);
});

test('GET /store/payment-origins answers through the publishable gate', async (t) => {
  const { gate, addKey } = await open(t);
  const manifests = [
    {
      name: 'pay-a',
      manifest: {
        payment_origins: {
          script_src: ['https://js.pay.example'],
          frame_src: ['https://js.pay.example', 'https://3ds.pay.example'],
          connect_src: ['https://api.pay.example'],
        },
      },
    },
    {
      name: 'pay-b',
      manifest: { payment_origins: { script_src: ['https://js.pay.example', 'https://b.pay.example'] } },
    },
    { name: 'idle', manifest: { payment_origins: { script_src: ['https://idle.pay.example'] } } },
  ];
  const { layer } = mount({
    gate,
    activeManifests: () =>
      manifests
        .filter((entry) => entry.name !== 'idle')
        .map((entry) => ({ name: entry.name, manifest: entry.manifest })),
  });

  const key = await addKey({ routes: [ROUTE_KEY] });
  const ok = await call(layer, 'GET', '/store/payment-origins', {
    headers: { origin: ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=30');
  assert.equal(ok.json.items.length, 2);
  assert.equal(ok.json.items[0].plugin, 'pay-a');
  assert.deepEqual(ok.json.items[0].script_src, ['https://js.pay.example']);
  assert.deepEqual(ok.json.items[0].img_src, []);
  assert.deepEqual(ok.json.combined.script_src, ['https://b.pay.example', 'https://js.pay.example']);
  assert.deepEqual(ok.json.combined.frame_src, ['https://3ds.pay.example', 'https://js.pay.example']);

  const noKey = await call(layer, 'GET', '/store/payment-origins', { headers: { origin: ORIGIN } });
  assert.equal(noKey.status, 403);
  assert.equal(noKey.json.error.message, FORBIDDEN_MESSAGE);

  const wrongOrigin = await call(layer, 'GET', '/store/payment-origins', {
    headers: { origin: OTHER_ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.json.error.message, FORBIDDEN_MESSAGE);

  const limitedKey = await addKey({ routes: ['catalog:list'] });
  const wrongRoute = await call(layer, 'GET', '/store/payment-origins', {
    headers: { origin: ORIGIN, 'x-publishable-key': limitedKey },
  });
  assert.equal(wrongRoute.status, 403);
  assert.equal(wrongRoute.json.error.message, FORBIDDEN_MESSAGE);
});

test('OPTIONS /store/payment-origins answers CORS for an allowed origin and 403 otherwise', async (t) => {
  const { gate, addKey } = await open(t);
  const { layer } = mount({ gate, activeManifests: () => [] });
  const key = await addKey({ routes: [] });

  const ok = await call(layer, 'OPTIONS', '/store/payment-origins', {
    headers: { origin: ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(ok.status, 204, ok.text);
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(ok.headers.get('access-control-allow-methods'), 'GET');

  const denied = await call(layer, 'OPTIONS', '/store/payment-origins', {
    headers: { origin: OTHER_ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.error.message, FORBIDDEN_MESSAGE);
});

test('missing gate refuses GET and OPTIONS', async () => {
  const { layer } = mount({ gate: null, activeManifests: () => [] });
  const get = await call(layer, 'GET', '/store/payment-origins', {
    headers: { origin: ORIGIN, 'x-publishable-key': 'pk_test' },
  });
  assert.equal(get.status, 403);
  assert.equal(get.json.error.message, FORBIDDEN_MESSAGE);
  const options = await call(layer, 'OPTIONS', '/store/payment-origins', {
    headers: { origin: ORIGIN, 'x-publishable-key': 'pk_test' },
  });
  assert.equal(options.status, 403);
});

test('kernel payment-origins route on PostgreSQL', { skip: skipPg || !BUNDLE }, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  const scope = commerce.scope();

  const created = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pk-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: scope.tenant,
      store_id: scope.store,
      allowed_origins: [ORIGIN],
      allowed_routes: [],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const keyBody = await created.json();
  const key = keyBody.key;

  const browserCall = (method, routePath, { origin = ORIGIN, publishableKey = key } = {}) =>
    commerce.h.call(method, routePath, {
      headers: {
        Origin: origin,
        ...(publishableKey ? { 'X-Publishable-Key': publishableKey } : {}),
      },
    });

  const ok = await browserCall('GET', '/store/payment-origins');
  assert.equal(ok.status, 200, await ok.clone().text());
  const body = await ok.json();
  assert.deepEqual(body.items, []);
  assert.deepEqual(body.combined, emptyCombined());
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=30');

  const denied = await browserCall('GET', '/store/payment-origins', { origin: OTHER_ORIGIN });
  assert.equal(denied.status, 403);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error.code, 'forbidden');
  assert.equal(deniedBody.error.message, FORBIDDEN_MESSAGE);
});
