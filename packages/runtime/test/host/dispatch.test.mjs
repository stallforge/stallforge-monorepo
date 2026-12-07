import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { startServer } from '../../src/http/server.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { buildRoutes } from '../../src/loader/routes.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { bearerAuthenticate } from '../http/helpers.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

const QUEUE_INPUT = { queue: 'orders', payload: { sku: 'a' } };
const QUEUE_OUTPUT = { message_id: 'm1', duplicate: false };
const PAY_INPUT = { order_id: 'o1', amount: '100', currency: 'USD', capture_method: 'automatic' };
const PAY_OUTPUT = { session_id: 's1', status: 'authorized' };

function baseHost(t, { manifests, call, claimants, scope } = {}) {
  return openSqliteStore(t).then((store) => {
    const audit = createAudit({ store });
    const settings = createSettings({ audit });
    const backend = createSqliteDataBackend({ store });
    const host = createHostAreas({
      store,
      audit,
      vault: { get: async () => null },
      settings,
      backend,
      loader: {
        call: call ?? (async () => null),
        manifestOf: (name) => manifests[name] ?? null,
        isActive: () => true,
        claimants: claimants ?? (() => []),
      },
      log: silentLogger,
      scope: scope ?? (() => ({ tenant: 't1', store: 's1' })),
    });
    t.after(() => host.close());
    return host;
  });
}

test('slots.call reaches exclusive claimant; multi needs provider; unknown provider is not_found', async (t) => {
  const calls = [];
  const host = await baseHost(t, {
    manifests: {
      checkout: { capabilities: ['slots:call'] },
      'queue-a': { capabilities: ['data:own'], slots: [{ slot: 'queue', mode: 'exclusive' }] },
      'pay-a': { capabilities: ['data:own'], slots: [{ slot: 'payment', mode: 'multi' }] },
    },
    claimants: (slot) => (slot === 'queue' ? ['queue-a'] : slot === 'payment' ? ['pay-a'] : []),
    call: async (plugin, handler, input) => {
      calls.push({ plugin, handler, input });
      if (plugin === 'queue-a') return QUEUE_OUTPUT;
      if (plugin === 'pay-a') return PAY_OUTPUT;
      return null;
    },
  });

  const exclusive = await host.invoke('checkout', 'slots.call', [
    { slot: 'queue', handler: 'enqueue', input: QUEUE_INPUT },
  ]);
  assert.deepEqual(exclusive, QUEUE_OUTPUT);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].plugin, 'queue-a');

  await assert.rejects(
    () => host.invoke('checkout', 'slots.call', [{ slot: 'payment', handler: 'createSession', input: PAY_INPUT }]),
    (error) => error.code === 'bad_input',
  );
  assert.equal(calls.length, 1);

  await assert.rejects(
    () =>
      host.invoke('checkout', 'slots.call', [
        { slot: 'payment', handler: 'createSession', input: PAY_INPUT, provider: 'missing' },
      ]),
    (error) => error.code === 'not_found',
  );
  assert.equal(calls.length, 1);

  const multi = await host.invoke('checkout', 'slots.call', [
    { slot: 'payment', handler: 'createSession', input: PAY_INPUT, provider: 'pay-a' },
  ]);
  assert.deepEqual(multi, PAY_OUTPUT);
  assert.equal(calls.length, 2);
});

test('slot input and output are checked against the shape; bad input never reaches the provider', async (t) => {
  let providerRuns = 0;
  const host = await baseHost(t, {
    manifests: {
      checkout: { capabilities: ['slots:call'] },
      'queue-a': { capabilities: ['data:own'], slots: [{ slot: 'queue', mode: 'exclusive' }] },
    },
    claimants: (slot) => (slot === 'queue' ? ['queue-a'] : []),
    call: async () => {
      providerRuns += 1;
      return QUEUE_OUTPUT;
    },
  });

  await assert.rejects(
    () => host.invoke('checkout', 'slots.call', [{ slot: 'queue', handler: 'enqueue', input: {} }]),
    (error) => error.code === 'bad_input',
  );
  assert.equal(providerRuns, 0);

  const hostBadOut = await baseHost(t, {
    manifests: {
      checkout: { capabilities: ['slots:call'] },
      'queue-a': { capabilities: ['data:own'], slots: [{ slot: 'queue', mode: 'exclusive' }] },
    },
    claimants: (slot) => (slot === 'queue' ? ['queue-a'] : []),
    call: async () => ({ wrong: true }),
  });
  await assert.rejects(
    () => hostBadOut.invoke('checkout', 'slots.call', [{ slot: 'queue', handler: 'enqueue', input: QUEUE_INPUT }]),
    (error) => error.code === 'handler_failed',
  );
});

test('listed provider error codes pass through and the host never retries', async (t) => {
  let runs = 0;
  const host = await baseHost(t, {
    manifests: {
      checkout: { capabilities: ['slots:call'] },
      'queue-a': { capabilities: ['data:own'], slots: [{ slot: 'queue', mode: 'exclusive' }] },
    },
    claimants: (slot) => (slot === 'queue' ? ['queue-a'] : []),
    call: async () => {
      runs += 1;
      const error = new Error('busy');
      error.code = 'unavailable';
      throw error;
    },
  });
  await assert.rejects(
    () => host.invoke('checkout', 'slots.call', [{ slot: 'queue', handler: 'enqueue', input: QUEUE_INPUT }]),
    (error) => error.code === 'unavailable',
  );
  assert.equal(runs, 1);
});

test('plugins.call reaches declared services; undeclared service and dependency fail', async (t) => {
  const host = await baseHost(t, {
    manifests: {
      cart: {
        capabilities: ['plugins:call'],
        dependencies: [{ plugin: 'catalog', range: '^0.1.0' }],
      },
      catalog: {
        capabilities: ['data:own'],
        services: [{ name: 'quote', handler: 'quote' }],
      },
      inventory: {
        capabilities: ['data:own'],
        services: [{ name: 'quote', handler: 'quote' }],
      },
    },
    call: async (plugin, handler, input) => {
      assert.equal(plugin, 'catalog');
      assert.equal(handler, 'quote');
      return { ok: true, sku: input.sku };
    },
  });

  const result = await host.invoke('cart', 'plugins.call', [
    { plugin: 'catalog', service: 'quote', input: { sku: 'sku-1' } },
  ]);
  assert.deepEqual(result, { ok: true, sku: 'sku-1' });

  await assert.rejects(
    () => host.invoke('cart', 'plugins.call', [{ plugin: 'catalog', service: 'missing', input: {} }]),
    (error) => error.code === 'not_found',
  );
  await assert.rejects(
    () => host.invoke('cart', 'plugins.call', [{ plugin: 'inventory', service: 'quote', input: {} }]),
    (error) => error.code === 'capability_denied',
  );
});

test('nested calls past depth 8 fail with unavailable; parallel chains keep separate counters', async (t) => {
  /** @type {ReturnType<typeof createHostAreas> | null} */
  let host = null;
  host = await baseHost(t, {
    manifests: {
      starter: {
        capabilities: ['plugins:call'],
        dependencies: [{ plugin: 'alpha', range: '^0.1.0' }],
      },
      alpha: {
        capabilities: ['plugins:call'],
        dependencies: [{ plugin: 'beta', range: '^0.1.0' }],
        services: [{ name: 'bounce', handler: 'bounce' }],
      },
      beta: {
        capabilities: ['plugins:call'],
        dependencies: [{ plugin: 'alpha', range: '^0.1.0' }],
        services: [{ name: 'bounce', handler: 'bounce' }],
      },
      shallow: {
        capabilities: ['plugins:call'],
        dependencies: [{ plugin: 'leaf', range: '^0.1.0' }],
      },
      leaf: {
        capabilities: ['data:own'],
        services: [{ name: 'ping', handler: 'ping' }],
      },
    },
    call: async (plugin, handler, input) => {
      if (handler === 'bounce') {
        return host.invoke(plugin, 'plugins.call', [
          {
            plugin: input.peer,
            service: 'bounce',
            input: { peer: input.self, self: input.peer, hops: (input.hops ?? 0) + 1 },
          },
        ]);
      }
      if (handler === 'ping') return { ok: true };
      return null;
    },
  });

  await assert.rejects(
    () =>
      host.invoke('starter', 'plugins.call', [
        { plugin: 'alpha', service: 'bounce', input: { peer: 'beta', self: 'alpha', hops: 0 } },
      ]),
    (error) => error.code === 'unavailable' && /depth|8/.test(error.message),
  );

  const shallow = () => host.invoke('shallow', 'plugins.call', [{ plugin: 'leaf', service: 'ping', input: {} }]);
  const results = await Promise.all([shallow(), shallow(), shallow()]);
  assert.deepEqual(results, [{ ok: true }, { ok: true }, { ok: true }]);
});

test('slot and plugin calls run under the caller scope', async (t) => {
  /** @type {{ tenant: string | null, store: string | null }} */
  let scopeNow = { tenant: 'tenant-a', store: 'store-a' };
  const seen = [];
  const host = await baseHost(t, {
    manifests: {
      checkout: {
        capabilities: ['slots:call', 'plugins:call'],
        dependencies: [{ plugin: 'catalog', range: '^0.1.0' }],
      },
      'queue-a': { capabilities: ['data:own'], slots: [{ slot: 'queue', mode: 'exclusive' }] },
      catalog: {
        capabilities: ['data:own'],
        services: [{ name: 'quote', handler: 'quote' }],
      },
    },
    claimants: (slot) => (slot === 'queue' ? ['queue-a'] : []),
    scope: () => ({ ...scopeNow }),
    call: async (plugin) => {
      seen.push({ plugin, scope: { ...scopeNow } });
      if (plugin === 'queue-a') return QUEUE_OUTPUT;
      return { ok: true };
    },
  });

  await host.invoke('checkout', 'slots.call', [{ slot: 'queue', handler: 'enqueue', input: QUEUE_INPUT }]);
  await host.invoke('checkout', 'plugins.call', [{ plugin: 'catalog', service: 'quote', input: {} }]);
  assert.deepEqual(seen, [
    { plugin: 'queue-a', scope: { tenant: 'tenant-a', store: 'store-a' } },
    { plugin: 'catalog', scope: { tenant: 'tenant-a', store: 'store-a' } },
  ]);

  scopeNow = { tenant: 'tenant-b', store: 'store-b' };
  await host.invoke('checkout', 'slots.call', [{ slot: 'queue', handler: 'enqueue', input: QUEUE_INPUT }]);
  assert.deepEqual(seen[2].scope, { tenant: 'tenant-b', store: 'store-b' });
});

test('manifest route idempotency required replays without a second handler run', async (t) => {
  const store = await openSqliteStore(t);
  let hits = 0;
  const [built] = buildRoutes(
    {
      name: 'shop',
      type: 'example',
      routes: [
        {
          method: 'POST',
          path: '/checkout',
          handler: 'checkout',
          policy: 'orders:write',
          idempotency: 'required',
        },
      ],
    },
    async (_plugin, _handler, request) => {
      hits += 1;
      return { status: 201, body: { sku: request.body?.sku, n: hits } };
    },
  );
  assert.equal(built.idempotency, 'required');

  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: async () => true,
    authenticate: bearerAuthenticate,
    logger: silentLogger,
    idempotency: createIdempotency({ store, scope: () => ({ tenant: 't1', store: 's1' }) }),
  });
  layer.register(built);
  const { server, port } = await startServer({ layer, port: 0 });
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const post = (key, body) =>
    fetch(`http://127.0.0.1:${port}${built.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer staff',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });
  const first = await post('k1', { sku: 'a' });
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { sku: 'a', n: 1 });
  const replay = await post('k1', { sku: 'a' });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(await replay.json(), { sku: 'a', n: 1 });
  assert.equal(hits, 1);
});

const SEND = (channel) => ({ channel, to: 'buyer@example.test', subject: 'Hi', body_text: 'Hello' });
const notifyManifests = {
  checkout: { capabilities: ['slots:call'] },
  'a-feed': { capabilities: [], slots: [{ slot: 'notification', mode: 'exclusive', scope_value: 'feed' }] },
  'b-email': { capabilities: [], slots: [{ slot: 'notification', mode: 'exclusive', scope_value: 'email' }] },
};

test('a channel-scoped slot passes input.channel to claimants and calls the first match', async (t) => {
  const seen = [];
  const calls = [];
  const host = await baseHost(t, {
    manifests: notifyManifests,
    claimants: (slot, scopeValue) => {
      seen.push([slot, scopeValue]);
      return scopeValue === 'email' ? ['b-email', 'a-feed'] : [];
    },
    call: async (plugin) => {
      calls.push(plugin);
      return { message_id: 'n1', status: 'queued' };
    },
  });
  await host.invoke('checkout', 'slots.call', [{ slot: 'notification', handler: 'send', input: SEND('email') }]);
  assert.deepEqual(seen, [['notification', 'email']]);
  assert.deepEqual(calls, ['b-email']);
});

test('unmatched channel returns not_found', async (t) => {
  const seen = [];
  const host = await baseHost(t, {
    manifests: notifyManifests,
    claimants: (slot, scopeValue) => {
      seen.push([slot, scopeValue]);
      return [];
    },
    call: async () => assert.fail('no plugin may run'),
  });
  await assert.rejects(
    () => host.invoke('checkout', 'slots.call', [{ slot: 'notification', handler: 'send', input: SEND('sms') }]),
    (error) => error.code === 'not_found',
  );
  assert.deepEqual(seen, [['notification', 'sms']]);
});

test('a slot without channel scope and a non-string channel give claimants no scope value', async (t) => {
  const seen = [];
  const host = await baseHost(t, {
    manifests: {
      ...notifyManifests,
      'queue-a': { capabilities: [], slots: [{ slot: 'queue', mode: 'exclusive' }] },
    },
    claimants: (slot, scopeValue) => {
      seen.push([slot, scopeValue]);
      return slot === 'queue' ? ['queue-a'] : ['a-feed'];
    },
    call: async () => QUEUE_OUTPUT,
  });
  await host
    .invoke('checkout', 'slots.call', [
      { slot: 'queue', handler: 'enqueue', input: { ...QUEUE_INPUT, channel: 'email' } },
    ])
    .catch(() => null);
  await host
    .invoke('checkout', 'slots.call', [{ slot: 'notification', handler: 'send', input: { ...SEND('x'), channel: 7 } }])
    .catch(() => null);
  await host
    .invoke('checkout', 'slots.call', [{ slot: 'notification', handler: 'describe', input: {} }])
    .catch(() => null);
  assert.deepEqual(seen, [
    ['queue', undefined],
    ['notification', undefined],
    ['notification', undefined],
  ]);
});

test('named provider reaches a non-first claimant', async (t) => {
  const calls = [];
  const host = await baseHost(t, {
    manifests: notifyManifests,
    claimants: () => ['a-feed', 'b-email'],
    call: async (plugin) => {
      calls.push(plugin);
      return { channels: ['email'] };
    },
  });
  const out = await host.invoke('checkout', 'slots.call', [
    { slot: 'notification', handler: 'describe', provider: 'b-email', input: {} },
  ]);
  assert.deepEqual(out, { channels: ['email'] });
  assert.deepEqual(calls, ['b-email']);
});

test('a named provider that does not serve the channel is not_found and the first claimant answers unnamed calls', async (t) => {
  const calls = [];
  const host = await baseHost(t, {
    manifests: notifyManifests,
    claimants: (_slot, scopeValue) => (scopeValue === 'email' ? ['b-email'] : ['a-feed', 'b-email']),
    call: async (plugin) => {
      calls.push(plugin);
      return { channels: ['feed'] };
    },
  });
  await assert.rejects(
    () =>
      host.invoke('checkout', 'slots.call', [
        { slot: 'notification', handler: 'send', provider: 'a-feed', input: SEND('email') },
      ]),
    (error) => error.code === 'not_found',
  );
  assert.deepEqual(calls, []);
  await host.invoke('checkout', 'slots.call', [{ slot: 'notification', handler: 'describe', input: {} }]);
  assert.deepEqual(calls, ['a-feed']);
});
