import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HttpError } from '../../src/http/errors.mjs';
import { createPublicLimiter } from '../../src/http/public-limit.mjs';
import { createPublishableGate, normalizeOrigin } from '../../src/http/publishable.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { buildRoutes } from '../../src/loader/routes.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newKey } from '../../src/tenancy/store-resolve.mjs';
import { checkRoutes } from '../../tools/check-routes.mjs';
import { call, makeLayer } from './helpers.mjs';

const routeModule = new URL('../../src/http/route.mjs', import.meta.url).href;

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

test('wrap binds the admitted store through bindScope for the handler', async (t) => {
  const { store, addKey } = await open(t);
  const key = await addKey();
  /** @type {{ tenant: string, store: string } | null} */
  let bound = null;
  const gate = createPublishableGate({
    store,
    bindScope: (scope, fn) => {
      bound = scope;
      return fn();
    },
  });
  const wrapped = gate.wrap(async () => ({ status: 200, body: { ok: true } }), { routeKey: ROUTE });
  await wrapped({
    method: 'GET',
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    ip: '127.0.0.1',
  });
  assert.deepEqual(bound, { tenant: 't1', store: 's1' });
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

test('buildRoutes wires the gate and field filter around a publishable plugin route', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ routes: ['shop:listThings'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-fields-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({ allow: ['id', 'title'] }));
  let seen = null;
  const routes = buildRoutes(
    {
      name: 'shop',
      type: 'example',
      routes: [
        {
          method: 'GET',
          path: '/things',
          handler: 'listThings',
          policy: 'publishable',
          public_fields: 'fields.json',
        },
      ],
    },
    async (_plugin, _handler, request) => {
      seen = request;
      return { status: 200, body: { id: '1', title: 'Hat', secret: 'no' } };
    },
    ['system'],
    { gate, pluginDir: dir },
  );
  assert.equal(routes.length, 2);
  assert.equal(routes[0].policy.publishable, true);
  assert.equal(routes[1].method, 'OPTIONS');
  const { layer } = makeLayer(routes);
  const ok = await call(layer, 'GET', '/plugins/shop/things', {
    headers: { origin: ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { id: '1', title: 'Hat' });
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual([seen.tenant, seen.store], ['t1', 's1']);
  assert.equal(seen.headers.authorization, undefined);
  assert.equal(seen.headers.cookie, undefined);

  const denied = await call(layer, 'GET', '/plugins/shop/things', {
    headers: { origin: 'https://evil.example', 'x-publishable-key': key },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.error.code, 'forbidden');
});

test('buildRoutes emits one OPTIONS route when two methods share a path', async (t) => {
  const { gate, addKey } = await open(t);
  const all = await addKey();
  const putOnly = await addKey({ routes: ['shop:putLine'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-shared-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({ allow: ['id'] }));
  const routes = buildRoutes(
    {
      name: 'shop',
      type: 'example',
      routes: [
        {
          method: 'PUT',
          path: '/carts/:id/lines/:variant_id',
          handler: 'putLine',
          policy: 'publishable',
          public_fields: 'fields.json',
        },
        {
          method: 'DELETE',
          path: '/carts/:id/lines/:variant_id',
          handler: 'deleteLine',
          policy: 'publishable',
          public_fields: 'fields.json',
        },
      ],
    },
    async () => ({ status: 200, body: { id: '1' } }),
    ['system'],
    { gate, pluginDir: dir },
  );
  assert.equal(routes.length, 3);
  assert.equal(routes.filter((route) => route.method === 'OPTIONS').length, 1);
  const { layer } = makeLayer(routes);

  const both = await call(layer, 'OPTIONS', '/plugins/shop/carts/c1/lines/v1', {
    headers: { origin: ORIGIN, 'x-publishable-key': all },
  });
  assert.equal(both.status, 204);
  assert.match(both.headers.get('access-control-allow-methods') ?? '', /PUT/);
  assert.match(both.headers.get('access-control-allow-methods') ?? '', /DELETE/);

  const limited = await call(layer, 'OPTIONS', '/plugins/shop/carts/c1/lines/v1', {
    headers: { origin: ORIGIN, 'x-publishable-key': putOnly },
  });
  assert.equal(limited.status, 204);
  assert.match(limited.headers.get('access-control-allow-methods') ?? '', /PUT/);
  assert.equal((limited.headers.get('access-control-allow-methods') ?? '').includes('DELETE'), false);
});

test('a publishable key does not open a staff permission route', async (t) => {
  const { addKey } = await open(t);
  const key = await addKey();
  const route = defineRoute({
    method: 'GET',
    path: '/staff/orders',
    stages: STAGES,
    policy: { permission: 'orders:read' },
    handler: async () => ({ body: { ok: true } }),
  });
  const { layer } = makeLayer([route]);
  const response = await call(layer, 'GET', '/staff/orders', {
    headers: { origin: ORIGIN, 'x-publishable-key': key },
  });
  assert.equal(response.status, 401);
});

test('check-routes lists publishable routes and fails without an allow-list file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'route-check-pub-'));
  const write = (rel, text) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  write(
    'src/core.routes.mjs',
    `import { defineRoute } from '${routeModule}';\nexport const routes = [defineRoute({ method: 'GET', path: '/x/ok', stages: ['system'], policy: { authenticated: true }, handler: async () => undefined })];\n`,
  );
  write(
    'plugins/storefront/plugin.json',
    JSON.stringify({
      manifest_version: 0,
      name: 'storefront',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'example',
      sdk: '^0.4.0',
      entry: 'src/index.ts',
      routes: [
        {
          method: 'GET',
          path: '/products',
          handler: 'listProducts',
          policy: 'publishable',
          public_fields: 'missing-fields.json',
        },
        { method: 'GET', path: '/health', handler: 'health', policy: 'catalog:read' },
      ],
      policies: [{ resource: 'catalog', operations: ['read'] }],
    }),
  );
  write(
    'plugins/bare/plugin.json',
    JSON.stringify({
      manifest_version: 0,
      name: 'bare',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'example',
      sdk: '^0.4.0',
      entry: 'src/index.ts',
      routes: [{ method: 'GET', path: '/x', handler: 'x' }],
      policies: [],
    }),
  );

  const result = await checkRoutes(root);
  assert.ok(
    result.publishableRoutes.some((line) => line.includes('storefront') && line.includes('missing-fields.json')),
  );
  assert.ok(result.violations.some((line) => /missing-fields\.json/.test(line)));
  assert.ok(
    result.violations.some(
      (line) => /bare.*declares no access policy/i.test(line) || /bare.*no access policy/.test(line),
    ),
  );

  write('plugins/storefront/missing-fields.json', JSON.stringify({ allow: ['id'] }));
  write(
    'plugins/bare/plugin.json',
    JSON.stringify({
      manifest_version: 0,
      name: 'bare',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'example',
      sdk: '^0.4.0',
      entry: 'src/index.ts',
      routes: [{ method: 'GET', path: '/x', handler: 'x', policy: 'catalog:read' }],
      policies: [{ resource: 'catalog', operations: ['read'] }],
    }),
  );
  const fixed = await checkRoutes(root);
  assert.deepEqual(
    fixed.violations.filter((line) => line.includes('missing-fields') || line.includes('bare')),
    [],
  );
  assert.ok(fixed.publishableRoutes.some((line) => /storefront GET \/products/.test(line)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('two stores sharing one IP do not share a limiter bucket; checkout refuses the second call in one second', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publishable-limit-'));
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
  for (const id of ['s1', 's2']) {
    await store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      't1',
      id,
      'active',
      '2026-01-01T00:00:00.000Z',
    ]);
  }
  const addKey = async (storeId) => {
    const { key, hash, prefix } = newKey();
    await store.run(
      'INSERT INTO publishable_keys (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        `k-${prefix}`,
        't1',
        storeId,
        hash,
        prefix,
        JSON.stringify([ORIGIN]),
        JSON.stringify([]),
        'active',
        '2026-01-01T00:00:00.000Z',
      ],
    );
    return key;
  };
  const keyA = await addKey('s1');
  const keyB = await addKey('s2');
  const now = 0;
  const limiter = createPublicLimiter({ clock: () => now });
  const gate = createPublishableGate({ store, limiter });
  const wrapped = gate.wrap(async () => ({ body: { ok: true } }), {
    routeKey: 'orders:checkout',
    idempotency: 'required',
  });
  const hit = (key) =>
    wrapped({
      method: 'POST',
      ip: '203.0.113.10',
      headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    });

  assert.deepEqual((await hit(keyA)).body, { ok: true });
  await assert.rejects(
    () => hit(keyA),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.code, 'rate_limited');
      assert.equal(error.status, 429);
      assert.ok(error.headers['retry-after']);
      return true;
    },
  );
  assert.deepEqual((await hit(keyB)).body, { ok: true }, 'store B keeps its own bucket on the same IP');
});

test('admit and preflight send access-control-allow-credentials only when credentials is true', async (t) => {
  const { gate, addKey } = await open(t);
  const key = await addKey({ routes: [ROUTE] });
  const admittedCreds = await gate.admit({
    method: 'GET',
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    routeKey: ROUTE,
    credentials: true,
  });
  assert.equal(admittedCreds.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(admittedCreds.headers.vary, 'Origin');
  assert.equal(admittedCreds.headers['access-control-allow-credentials'], 'true');

  const preflightCreds = await gate.preflight({
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    routeKey: ROUTE,
    allowMethods: ['GET', 'POST'],
    credentials: true,
  });
  assert.equal(preflightCreds.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(preflightCreds.headers.vary, 'Origin');
  assert.equal(preflightCreds.headers['access-control-allow-credentials'], 'true');

  const preflightPlain = await gate.preflight({
    headers: headers({ origin: ORIGIN, 'x-publishable-key': key }),
    routeKey: ROUTE,
    allowMethods: ['GET'],
    credentials: false,
  });
  assert.equal(preflightPlain.headers['access-control-allow-credentials'], undefined);
});

test('check-routes lists customer routes and rejects missing customer public_fields', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'route-check-customer-'));
  const write = (rel, text) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  write(
    'src/core.routes.mjs',
    `import { defineRoute } from '${routeModule}';\nexport const routes = [defineRoute({ method: 'GET', path: '/x/ok', stages: ['system'], policy: { authenticated: true }, handler: async () => undefined })];\n`,
  );
  write(
    'plugins/accounts/plugin.json',
    JSON.stringify({
      manifest_version: 0,
      name: 'accounts',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'example',
      sdk: '^0.4.0',
      entry: 'src/index.ts',
      routes: [
        { method: 'GET', path: '/me', handler: 'me', policy: 'customer', public_fields: 'me-fields.json' },
        { method: 'GET', path: '/bad', handler: 'bad', policy: 'customer' },
      ],
    }),
  );
  write('plugins/accounts/me-fields.json', JSON.stringify({ allow: ['id'] }));

  const first = await checkRoutes(root);
  assert.ok(first.customerRoutes.some((line) => line.includes('accounts GET /me') && line.includes('me-fields.json')));
  assert.ok(first.violations.some((line) => line.includes('/bad') && line.includes('public_fields')));

  write(
    'plugins/accounts/plugin.json',
    JSON.stringify({
      manifest_version: 0,
      name: 'accounts',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'example',
      sdk: '^0.4.0',
      entry: 'src/index.ts',
      routes: [{ method: 'GET', path: '/me', handler: 'me', policy: 'customer', public_fields: 'me-fields.json' }],
    }),
  );
  const fixed = await checkRoutes(root);
  assert.deepEqual(fixed.violations, []);
  fs.rmSync(root, { recursive: true, force: true });
});
