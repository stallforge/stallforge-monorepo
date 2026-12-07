import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertAdapter,
  assertInstance,
  createGuard,
  errorAnswer,
  HOST_LIMITS,
  INSTANCE_METHODS,
  lowerHeaders,
  matchRoute,
  normalizeRouteAnswer,
  normalizeRouteRequest,
  resolveLimits,
} from '../src/host-contract.mjs';
import { createHost, DISPOSE_TIMEOUT_MS } from '../src/host-fake.mjs';

const code = (expected) => (error) => error?.code === expected;
const fast = { timeoutMs: 60, blockMs: 40, breakerThreshold: 3 };

test('limits: frozen defaults, partial override, bad values refused, the fake host reads the same object', () => {
  assert.deepEqual({ ...HOST_LIMITS }, { timeoutMs: 5000, blockMs: 250, breakerThreshold: 5, disposeMs: 10000 });
  assert.ok(Object.isFrozen(HOST_LIMITS));
  assert.equal(resolveLimits({ timeoutMs: 7 }).timeoutMs, 7);
  assert.equal(resolveLimits().blockMs, 250);
  for (const bad of [{ nope: 1 }, { timeoutMs: 0 }, { blockMs: 1.5 }, { disposeMs: '5' }])
    assert.throws(() => resolveLimits(bad), TypeError);
  assert.equal(DISPOSE_TIMEOUT_MS, HOST_LIMITS.disposeMs);
  assert.equal(createHost({ limits: { timeoutMs: 9 } }).guard.limits.timeoutMs, 9);
});

test('routes: header names, template matching, request and answer checks, error envelope', () => {
  assert.deepEqual(lowerHeaders({ 'X-A': 1, B: 'c' }), { 'x-a': '1', b: 'c' });
  assert.deepEqual(matchRoute('/items/:id', '/items/a%20b'), { id: 'a b' });
  assert.deepEqual(matchRoute('/', '/'), {});
  for (const [template, path] of [
    ['/items/:id', '/items'],
    ['/items/:id', '/items/'],
    ['/a/b', '/a/c'],
    ['/items/:id', '/items/%E0'],
  ])
    assert.equal(matchRoute(template, path), null, path);
  const request = normalizeRouteRequest({ method: 'post', path: '/x', headers: { 'X-One': '1' } });
  assert.deepEqual(request, {
    method: 'POST',
    path: '/x',
    params: {},
    query: {},
    headers: { 'x-one': '1' },
    body: null,
  });
  for (const bad of [null, [], { path: 'x' }, { path: '/x', method: 'TRACE' }, { path: '/x', extra: 1 }])
    assert.throws(() => normalizeRouteRequest(bad), code('bad_input'));

  const withActor = normalizeRouteRequest({
    method: 'get',
    path: '/me',
    actor: { type: 'customer', id: 'cust_1', session_id: 'sess_1' },
  });
  assert.deepEqual(withActor.actor, { type: 'customer', id: 'cust_1', session_id: 'sess_1' });
  assert.equal(Object.hasOwn(request, 'actor'), false);

  for (const badActor of [
    null,
    'cust_1',
    [],
    { type: 'staff', id: 'u1' },
    { type: 'customer', id: '' },
    { type: 'customer', id: 'c1', session_id: '' },
    { type: 'customer', id: 'c1', extra: 1 },
  ]) {
    assert.throws(
      () => normalizeRouteRequest({ method: 'GET', path: '/me', actor: badActor }),
      code('bad_input'),
      JSON.stringify(badActor),
    );
  }
  assert.deepEqual(normalizeRouteAnswer({ status: 204, headers: { 'X-A': 'b' } }), {
    status: 204,
    headers: { 'x-a': 'b' },
    body: null,
  });
  for (const bad of [null, { status: '200' }, { status: 99 }, { status: 600 }])
    assert.throws(() => normalizeRouteAnswer(bad), code('handler_failed'));
  const answer = errorAnswer(Object.assign(new Error('no'), { code: 'not_found' }));
  assert.deepEqual(answer, {
    status: 404,
    headers: {},
    body: { error: { code: 'not_found', message: 'no', details: null } },
  });
  assert.equal(errorAnswer(new Error('x')).status, 500);
});

test('adapter and instance checks list what is missing', () => {
  assert.throws(() => assertAdapter({ name: 'x' }), TypeError);
  assert.equal(assertAdapter({ name: 'x', create() {} }).name, 'x');
  assert.throws(() => assertInstance({ load() {} }), /lacks: unload/);
  assert.equal(INSTANCE_METHODS.length, 13);
});

test('guard: success, domain error, failures in a row, reset, onOpen once', async () => {
  const opened = [];
  const guard = createGuard({ limits: fast, onOpen: (plugin, reason) => opened.push([plugin, reason]) });
  assert.equal(await guard.run('p', 'a', async () => 7), 7);
  const boom = () =>
    guard.run('p', 'a', async () => {
      throw new Error('boom');
    });
  await assert.rejects(boom, /boom/);
  await assert.rejects(boom, /boom/);
  assert.equal(guard.snapshot('p').failures, 2);
  await assert.rejects(
    () =>
      guard.run('p', 'a', async () => {
        throw Object.assign(new Error('m'), { code: 'not_found' });
      }),
    code('not_found'),
  );
  assert.equal(guard.snapshot('p').failures, 0);
  for (let i = 0; i < 3; i += 1) await assert.rejects(boom, /boom/);
  assert.equal(guard.isOpen('p'), true);
  assert.deepEqual(opened, [['p', 'failure']]);
  await assert.rejects(() => guard.run('p', 'a', async () => 1), code('unavailable'));
  assert.equal(guard.isOpen('q'), false);
  guard.reset('p');
  assert.equal(await guard.run('p', 'a', async () => 1), 1);
});

test('guard: a synchronous throw counts whatever its code, a hang times out, a long synchronous part opens at once', async () => {
  const guard = createGuard({ limits: fast });
  for (let i = 0; i < 3; i += 1)
    await assert.rejects(
      () =>
        guard.run('s', 'a', () => {
          throw Object.assign(new Error('x'), { code: 'not_found' });
        }),
      code('not_found'),
    );
  assert.equal(guard.isOpen('s'), true);
  const slow = await assert
    .rejects(() => guard.run('h', 'a', () => new Promise(() => {})), code('handler_failed'))
    .then(() => guard.snapshot('h'));
  assert.equal(slow.failures, 1);
  const result = await guard.run('b', 'a', async () => {
    const end = Date.now() + 100;
    while (Date.now() < end);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(guard.snapshot('b').reason, 'blocked');
});

test('the fake host routes calls through the contract: answers, 404, error envelope', async () => {
  const host = createHost();
  const answer = await host.callRoute('missing', { path: '/x' });
  assert.equal(answer.status, 404);
  assert.equal(answer.body.error.code, 'unknown_plugin');
  assert.equal((await host.callRoute('missing', { path: 'x' })).body.error.code, 'bad_input');
  assert.equal(host.state('missing'), 'absent');
});

test('the fake host passes request.actor to handlers and exposes set-cookie in callRoute answers', async () => {
  const { loadPlugin } = await import('../src/loader.mjs');
  const { baseManifest, createFixture, makePluginDir } = await import('../src/testkit.mjs');
  const fixture = createFixture();
  const manifest = baseManifest({
    name: 'accounts',
    entry: 'index.mjs',
    capabilities: [],
    routes: [
      { method: 'GET', path: '/me', handler: 'me', policy: 'public' },
      { method: 'POST', path: '/sign-in', handler: 'signIn', policy: 'public' },
    ],
  });
  const dir = makePluginDir({
    manifest,
    files: {
      'index.mjs': `export default { async activate() {} };
export const handlers = {
  async me(input) { return { status: 200, body: { actor: input.actor ?? null } }; },
  async signIn() { return { status: 200, headers: { 'Set-Cookie': 'a=b' }, body: { ok: true } }; },
};`,
    },
  });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));

  const me = await fixture.host.callRoute('accounts', {
    method: 'GET',
    path: '/me',
    actor: { type: 'customer', id: 'cust_1', session_id: 'sess_1' },
  });
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { actor: { type: 'customer', id: 'cust_1', session_id: 'sess_1' } });

  const bad = await fixture.host.callRoute('accounts', {
    method: 'GET',
    path: '/me',
    actor: { type: 'staff', id: 'u1' },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'bad_input');

  const signed = await fixture.host.callRoute('accounts', { method: 'POST', path: '/sign-in' });
  assert.equal(signed.status, 200);
  assert.equal(signed.headers['set-cookie'], 'a=b');
});
