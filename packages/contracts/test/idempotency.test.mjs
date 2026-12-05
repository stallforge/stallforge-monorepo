import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  canonicalJson,
  checkKey,
  createIdempotencyStore,
  DEFAULT_TTL_MS,
  REPLAY_HEADER,
  requestHash,
  scopeId,
} from '../src/idempotency/reference.mjs';

const scope = { tenant: 't1', store: 's1', caller: 'user-1', route: 'POST /orders' };
const clock = () => {
  const state = { at: 1_000_000 };
  return {
    now: () => state.at,
    advance: (ms) => {
      state.at += ms;
    },
  };
};
const ok = { status: 201, body: { id: 'o1' } };

test('canonical json sorts keys, keeps array order and refuses values json cannot carry', () => {
  assert.equal(canonicalJson({ b: [2, 3], a: 1 }), '{"a":1,"b":[2,3]}');
  assert.equal(canonicalJson({ a: { d: 1, c: 2 } }), '{"a":{"c":2,"d":1}}');
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  for (const bad of [undefined, () => 1, Number.NaN, Number.POSITIVE_INFINITY, 1n, Symbol('s')])
    assert.throws(() => canonicalJson(bad), TypeError);
});

test('the request hash is the SHA-256 of the canonical body and ignores key order', () => {
  const expected = crypto.createHash('sha256').update('{"a":1,"b":[2,3]}').digest('hex');
  assert.equal(requestHash({ b: [2, 3], a: 1 }), expected);
  assert.equal(requestHash({ a: 1, b: [2, 3] }), expected);
  assert.equal(requestHash(undefined), requestHash(null));
  assert.notEqual(requestHash({ a: 1 }), requestHash({ a: 2 }));
});

test('key checks: missing and malformed keys are refused', () => {
  assert.deepEqual(checkKey(undefined), { ok: false, code: 'idempotency_key_missing', status: 400 });
  assert.deepEqual(checkKey(''), { ok: false, code: 'idempotency_key_missing', status: 400 });
  assert.equal(checkKey('a'.repeat(256)).ok, false);
  assert.equal(checkKey('has space').ok, false);
  assert.equal(checkKey('abc-123_X.y').ok, true);
});

test('the scope tuple needs tenant, store, caller and route', () => {
  for (const missing of ['tenant', 'store', 'caller', 'route']) {
    assert.throws(() => scopeId({ ...scope, [missing]: '' }, 'k'), TypeError);
  }
});

test('first call proceeds, a repeat while in flight is a 409 with Retry-After, a repeat after completion replays', () => {
  const store = createIdempotencyStore();
  const hash = requestHash({ a: 1 });
  assert.deepEqual(store.begin({ scope, key: 'k1', hash }), { kind: 'proceed' });
  const busy = store.begin({ scope, key: 'k1', hash });
  assert.equal(busy.kind, 'in_flight');
  assert.equal(busy.status, 409);
  assert.equal(busy.code, 'idempotency_in_flight');
  assert.equal(busy.headers['Retry-After'], '1');
  assert.deepEqual(store.complete({ scope, key: 'k1', response: ok }), { stored: true });
  const replay = store.begin({ scope, key: 'k1', hash });
  assert.equal(replay.kind, 'replay');
  assert.deepEqual(replay.response, ok);
  assert.equal(replay.headers[REPLAY_HEADER], 'true');
});

test('the same key with a different body is idempotency_key_reuse in both states', () => {
  const store = createIdempotencyStore();
  store.begin({ scope, key: 'k1', hash: requestHash({ a: 1 }) });
  const inFlight = store.begin({ scope, key: 'k1', hash: requestHash({ a: 2 }) });
  assert.equal(inFlight.kind, 'reuse');
  assert.equal(inFlight.code, 'idempotency_key_reuse');
  assert.equal(inFlight.status, 422);
  store.complete({ scope, key: 'k1', response: ok });
  assert.equal(store.begin({ scope, key: 'k1', hash: requestHash({ a: 2 }) }).kind, 'reuse');
});

test('each part of the scope tuple separates entries', () => {
  const store = createIdempotencyStore();
  const hash = requestHash({});
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'proceed');
  for (const change of [{ tenant: 't2' }, { store: 's2' }, { caller: 'user-2' }, { route: 'POST /carts' }]) {
    assert.equal(
      store.begin({ scope: { ...scope, ...change }, key: 'k', hash }).kind,
      'proceed',
      JSON.stringify(change),
    );
  }
  assert.equal(store.size(), 5);
});

test('a completed entry replays until the 24-hour TTL and then expires', () => {
  const time = clock();
  const store = createIdempotencyStore({ now: time.now });
  const hash = requestHash({ a: 1 });
  assert.equal(DEFAULT_TTL_MS, 86_400_000);
  store.begin({ scope, key: 'k', hash });
  store.complete({ scope, key: 'k', response: ok });
  time.advance(DEFAULT_TTL_MS - 1);
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'replay');
  time.advance(1);
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'proceed');
});

test('an in-flight entry that is older than the timeout counts as abandoned', () => {
  const time = clock();
  const store = createIdempotencyStore({ now: time.now, inFlightTimeoutMs: 1000 });
  const hash = requestHash({});
  store.begin({ scope, key: 'k', hash });
  time.advance(999);
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'in_flight');
  time.advance(1);
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'proceed');
});

test('a response of 500 or more is not stored and the key is released', () => {
  const store = createIdempotencyStore();
  const hash = requestHash({});
  store.begin({ scope, key: 'k', hash });
  assert.deepEqual(store.complete({ scope, key: 'k', response: { status: 503, body: {} } }), { stored: false });
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'proceed');
});

test('abandon releases an in-flight key and complete without a request in flight fails', () => {
  const store = createIdempotencyStore();
  const hash = requestHash({});
  assert.throws(() => store.complete({ scope, key: 'none', response: ok }), /without a request in flight/);
  store.begin({ scope, key: 'k', hash });
  store.abandon({ scope, key: 'k' });
  assert.equal(store.begin({ scope, key: 'k', hash }).kind, 'proceed');
});

test('a replayed response is a copy', () => {
  const store = createIdempotencyStore();
  const hash = requestHash({});
  store.begin({ scope, key: 'k', hash });
  store.complete({ scope, key: 'k', response: structuredClone(ok) });
  const first = store.begin({ scope, key: 'k', hash });
  first.response.body.id = 'changed';
  assert.equal(store.begin({ scope, key: 'k', hash }).response.body.id, 'o1');
});
