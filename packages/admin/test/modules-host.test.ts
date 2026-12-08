import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost, HostError, hostPathAllowed, type Transport } from '../src/modules/host.ts';

const TOKEN = 'secret-token-value-123';
const ok: Transport = async () => ({
  status: 200,
  headers: {
    forEach: (cb) => {
      cb('application/json', 'Content-Type');
      cb('abc', 'set-cookie');
      cb('r1', 'x-request-id');
    },
  },
  text: async () => '{"a":1}',
});
const make = (transport: Transport = ok, extra: { calls?: unknown[] } = {}) =>
  createHost({
    plugin: 'hello-plugin',
    locale: 'en',
    identityId: 'u1',
    permissions: ['orders:read'],
    theme: 'light',
    token: TOKEN,
    apiBase: 'https://api.example.test',
    transport: async (url, init) => {
      extra.calls?.push({ url, init });
      return transport(url, init);
    },
    t: (key) => key,
    navigate: () => undefined,
    announce: () => undefined,
    setDirty: () => undefined,
  });

test('paths under /api/ are allowed', () => {
  for (const path of ['/api/orders', '/api/orders/1?limit=5', '/api/screens/a-b/published']) {
    assert.equal(hostPathAllowed(path), true, path);
  }
});
test('paths outside /api/ and absolute addresses are refused', () => {
  for (const path of ['/admin/x', 'api/x', 'https://evil.test/api/x', '//evil.test/api/x', '/apix', '', 5]) {
    assert.equal(hostPathAllowed(path), false, String(path));
  }
});
test('climbing, doubled slashes, fragments and backslashes are refused', () => {
  for (const path of ['/api/../x', '/api/%2e%2e/x', '/api//x', '/api/x#y', '/api/x\\y', '/api/./x']) {
    assert.equal(hostPathAllowed(path), false, path);
  }
});
test('control characters and spaces are refused', () => {
  for (const path of ['/api/x\ny', '/api/x y', '/api/x\u0000']) {
    assert.equal(hostPathAllowed(path), false, JSON.stringify(path));
  }
});
test('an over-long path is refused', () => assert.equal(hostPathAllowed(`/api/${'a'.repeat(500)}`), false));
test('a bad path rejects with a typed error and sends nothing', async () => {
  const calls: unknown[] = [];
  await assert.rejects(
    () => make(ok, { calls }).api.fetch('/other'),
    (e: unknown) => e instanceof HostError && e.code === 'path',
  );
  assert.equal(calls.length, 0);
});
test('a body over 1 MB is refused before sending', async () => {
  await assert.rejects(
    () => make().api.fetch('/api/x', { method: 'POST', body: 'x'.repeat(1_048_577) }),
    (e: unknown) => e instanceof HostError && e.code === 'body_too_large',
  );
  assert.equal((await make().api.fetch('/api/x', { method: 'POST', body: 'x'.repeat(1_048_576) })).status, 200);
});
test('only four requests run at once and a finished one frees its slot', async () => {
  const release: Array<() => void> = [];
  const slow: Transport = () =>
    new Promise((resolve) =>
      release.push(() => resolve({ status: 200, headers: { forEach: () => undefined }, text: async () => '' })),
    );
  const host = make(slow);
  const running = [1, 2, 3, 4].map(() => host.api.fetch('/api/x'));
  await assert.rejects(
    () => host.api.fetch('/api/x'),
    (e: unknown) => e instanceof HostError && e.code === 'busy',
  );
  release[0]!();
  await running[0];
  const fifth = host.api.fetch('/api/x');
  for (const r of release.slice(1)) r();
  await Promise.all([...running, fifth]);
});
test('the method and request headers are limited to a short list', async () => {
  await assert.rejects(
    () => make().api.fetch('/api/x', { method: 'TRACE' }),
    (e: unknown) => e instanceof HostError && e.code === 'method',
  );
  await assert.rejects(
    () => make().api.fetch('/api/x', { headers: { authorization: 'Bearer other' } }),
    (e: unknown) => e instanceof HostError && e.code === 'header',
  );
});
test('the host and everything on it is frozen', () => {
  const host = make();
  assert.equal(Object.isFrozen(host), true);
  assert.equal(Object.isFrozen(host.api), true);
  assert.equal(Object.isFrozen(host.session), true);
  assert.equal(Object.isFrozen(host.session.permissions), true);
  assert.throws(() => {
    (host as unknown as { plugin: string }).plugin = 'x';
  }, TypeError);
});
test('the token is on no field of the host and not in its serialized form', () => {
  const host = make();
  assert.equal(JSON.stringify(host, (_k, v) => (typeof v === 'function' ? 'fn' : v)).includes(TOKEN), false);
  assert.deepEqual(Object.keys(host).sort(), [
    'announce',
    'api',
    'locale',
    'navigate',
    'plugin',
    'session',
    'setDirty',
    't',
    'theme',
    'version',
  ]);
});
test('the token is added to the request inside the host and never returned in an answer', async () => {
  const calls: Array<{ init: { headers: Record<string, string> } }> = [];
  const res = await make(ok, { calls }).api.fetch('/api/x');
  assert.equal(calls[0]!.init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(JSON.stringify(res).includes(TOKEN), false);
  assert.deepEqual(Object.keys(res.headers).sort(), ['content-type', 'x-request-id']);
  assert.deepEqual(res.body, { a: 1 });
});
test('the permission list on the host is a copy', () => {
  const source = ['orders:read'];
  const host = createHost({
    plugin: 'p',
    locale: 'en',
    identityId: 'u',
    permissions: source,
    theme: 'dark',
    token: TOKEN,
    apiBase: '',
    transport: ok,
    t: (k) => k,
    navigate: () => undefined,
    announce: () => undefined,
    setDirty: () => undefined,
  });
  source.push('orders:write');
  assert.deepEqual([...host.session.permissions], ['orders:read']);
});
