import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HttpError } from '../../src/http/errors.mjs';
import { createPublishableGate, normalizeOrigin } from '../../src/http/publishable.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newKey } from '../../src/tenancy/store-resolve.mjs';

const FORBIDDEN = 'You may not do this.';
const ORIGIN = 'https://shop.example';
const ROUTE = 'catalog:list';

async function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publishable-gate-'));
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
  await store.run('INSERT INTO store_hosts (host, for_tenant, for_store, created_at) VALUES (?, ?, ?, ?)', [
    'embed.example',
    't1',
    's1',
    '2026-01-01T00:00:00.000Z',
  ]);
  const gate = createPublishableGate({ store });
  return { store, gate, addKey };
}

function headers(extra = {}) {
  return Object.fromEntries(Object.entries(extra).map(([k, v]) => [k.toLowerCase(), v]));
}

async function catchForbidden(fn) {
  await assert.rejects(fn, (error) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.code, 'forbidden');
    assert.equal(error.status, 403);
    assert.equal(error.message, FORBIDDEN);
    return true;
  });
}

test('normalizeOrigin lower-cases scheme and host and keeps the port', () => {
  assert.equal(normalizeOrigin('https://SHOP.Example:8443'), 'https://shop.example:8443');
  assert.equal(normalizeOrigin('HTTP://LocalHost:3000'), 'http://localhost:3000');
  assert.equal(normalizeOrigin('null'), null);
  assert.equal(normalizeOrigin(null), null);
  assert.equal(normalizeOrigin(''), null);
  assert.equal(normalizeOrigin('https://shop.example/path'), null);
});

test('a known key, matching origin and allowed route admit the request with CORS headers', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ routes: [ROUTE] });
  const admitted = await gate.admit({
    method: 'GET',
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    routeKey: ROUTE,
  });
  assert.deepEqual([admitted.tenant, admitted.store], ['t1', 's1']);
  assert.equal(admitted.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(admitted.headers.vary, 'Origin');
  assert.equal(admitted.headers['access-control-allow-credentials'], undefined);
});

const denialCases = [
  {
    name: 'unknown key',
    setup: async ({ addKey }) => {
      await addKey();
      return {
        headers: headers({ origin: ORIGIN, 'x-publishable-key': 'pk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
        routeKey: ROUTE,
      };
    },
  },
  {
    name: 'wrong origin with a valid key',
    setup: async ({ addKey }) => {
      const key = await addKey();
      return {
        headers: headers({ origin: 'https://evil.example', 'x-publishable-key': key }),
        routeKey: ROUTE,
      };
    },
  },
  {
    name: 'null origin string',
    setup: async ({ addKey }) => {
      const key = await addKey();
      return { headers: headers({ origin: 'null', 'x-publishable-key': key }), routeKey: ROUTE };
    },
  },
  {
    name: 'missing origin',
    setup: async ({ addKey }) => {
      const key = await addKey();
      return { headers: headers({ 'x-publishable-key': key }), routeKey: ROUTE };
    },
  },
  {
    name: 'empty allowed origins',
    setup: async ({ addKey }) => {
      const key = await addKey({ origins: [] });
      return { headers: headers({ origin: ORIGIN, 'x-publishable-key': key }), routeKey: ROUTE };
    },
  },
  {
    name: 'route outside the allow-list',
    setup: async ({ addKey }) => {
      const key = await addKey({ routes: ['catalog:other'] });
      return { headers: headers({ origin: ORIGIN, 'x-publishable-key': key }), routeKey: ROUTE };
    },
  },
  {
    name: 'missing key header',
    setup: async () => ({ headers: headers({ origin: ORIGIN }), routeKey: ROUTE }),
  },
  {
    name: 'key only in the query string is ignored',
    setup: async ({ addKey }) => {
      const key = await addKey();
      return {
        headers: headers({ origin: ORIGIN }),
        routeKey: ROUTE,
        query: { 'x-publishable-key': key },
      };
    },
  },
];

for (const denial of denialCases) {
  test(`denial: ${denial.name} returns the same 403 body`, async (t) => {
    const ctx = await open(t);
    const input = await denial.setup(ctx);
    await catchForbidden(() => ctx.gate.admit({ method: 'GET', ...input }));
  });
}

test('an empty allowed_routes list admits every route key', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ routes: [] });
  const admitted = await gate.admit({
    method: 'GET',
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    routeKey: 'any:route',
  });
  assert.equal(admitted.store, 's1');
});

test('origin match is exact after lower-casing scheme and host', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ origins: ['https://shop.example'] });
  const admitted = await gate.admit({
    method: 'GET',
    headers: headers({ origin: 'https://SHOP.example', 'x-publishable-key': key }),
    routeKey: ROUTE,
  });
  assert.equal(admitted.headers['access-control-allow-origin'], 'https://SHOP.example');
  await catchForbidden(() =>
    gate.admit({
      method: 'GET',
      headers: headers({ origin: 'https://shop.example/', 'x-publishable-key': key }),
      routeKey: ROUTE,
    }),
  );
  await catchForbidden(() =>
    gate.admit({
      method: 'GET',
      headers: headers({ origin: 'https://shop.example:443', 'x-publishable-key': key }),
      routeKey: ROUTE,
    }),
  );
});

test('embed GET resolves by host with no Origin and rejects other methods', async (t) => {
  const { gate } = await open(t);
  const admitted = await gate.admit({
    method: 'GET',
    headers: headers({}),
    host: 'Embed.Example',
    embed: true,
    routeKey: 'files:serve',
  });
  assert.deepEqual([admitted.tenant, admitted.store], ['t1', 's1']);
  assert.equal(admitted.headers['access-control-allow-origin'], undefined);

  await catchForbidden(() =>
    gate.admit({
      method: 'POST',
      headers: headers({}),
      host: 'embed.example',
      embed: true,
      routeKey: 'files:serve',
    }),
  );
  await catchForbidden(() =>
    gate.admit({
      method: 'GET',
      headers: headers({}),
      host: 'unknown.example',
      embed: true,
      routeKey: 'files:serve',
    }),
  );
});

test('preflight OPTIONS for an allowed origin returns CORS headers without credentials', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey();
  const result = await gate.preflight({
    headers: headers({
      origin: ORIGIN,
      'x-publishable-key': key,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'content-type,x-publishable-key',
    }),
    routeKey: ROUTE,
    allowMethods: ['GET', 'POST'],
  });
  assert.equal(result.status, 204);
  assert.equal(result.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(result.headers.vary, 'Origin');
  assert.match(result.headers['access-control-allow-headers'], /Content-Type/);
  assert.match(result.headers['access-control-allow-headers'], /X-Publishable-Key/);
  assert.match(result.headers['access-control-allow-headers'], /Idempotency-Key/);
  assert.match(result.headers['access-control-allow-headers'], /Authorization/);
  assert.match(result.headers['access-control-allow-methods'], /GET/);
  assert.match(result.headers['access-control-allow-methods'], /POST/);
  assert.equal(result.headers['access-control-allow-credentials'], undefined);

  await catchForbidden(() =>
    gate.preflight({
      headers: headers({ origin: 'https://evil.example', 'x-publishable-key': key }),
      routeKey: ROUTE,
      allowMethods: ['GET'],
    }),
  );
});

test('wrap passes resolved tenant and store to the handler and withholds nothing about the client scope', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ routes: [ROUTE] });
  let seen = null;
  const wrapped = gate.wrap(
    async (ctx) => {
      seen = { tenant: ctx.tenant, store: ctx.store, headers: ctx.headers };
      return { body: { ok: true } };
    },
    { routeKey: ROUTE },
  );
  const result = await wrapped({
    method: 'GET',
    headers: headers({
      origin: ORIGIN,
      'x-publishable-key': key,
      authorization: 'Bearer secret',
      cookie: 'session=1',
      host: 'api.example',
    }),
    query: { 'x-publishable-key': 'ignored' },
  });
  assert.deepEqual(seen.tenant, 't1');
  assert.deepEqual(seen.store, 's1');
  assert.equal(result.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(result.body.ok, true);
});
