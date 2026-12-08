import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyComplete,
  classifyStart,
  completeKey,
  nextAttemptKey,
  parseAttempt,
  safeRedirectUrl,
  serializeAttempt,
} from '../src/lib/checkout.ts';

const CART = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const KEY = '5b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';

test('the key is reused while the cart is unchanged and the attempt has not ended', () => {
  const live = { cartId: CART, key: KEY, polls: 0, ended: false };
  assert.equal(nextAttemptKey(live, CART).key, KEY);
  assert.notEqual(nextAttemptKey({ ...live, ended: true }, CART).key, KEY);
  assert.notEqual(nextAttemptKey(live, `${CART}x`).key, KEY);
  const offered = '11111111-2222-4333-8444-555555555555';
  assert.equal(nextAttemptKey(null, CART, offered).key, offered);
  assert.equal(nextAttemptKey(live, CART, offered).key, KEY);
});

test('the attempt record round-trips and refuses junk', () => {
  const record = { cartId: CART, key: KEY, polls: 2, ended: false };
  assert.deepEqual(parseAttempt(serializeAttempt(record)), record);
  assert.equal(parseAttempt('nope'), null);
  assert.equal(parseAttempt(undefined), null);
});

test('complete keys differ per status check and never equal the attempt id', () => {
  assert.notEqual(completeKey(KEY, 0), completeKey(KEY, 1));
  assert.notEqual(completeKey(KEY, 0), KEY);
});

test('start answers map to kinds and never carry the server message', () => {
  const failed = (status, code, details = null) => ({
    ok: false,
    status,
    error: { code, message: 'server text', request_id: 'req_1', details },
  });
  assert.deepEqual(classifyStart(failed(409, 'conflict', { reason: 'policy_changed', policy_version: '2026-02' })), {
    kind: 'policy_changed',
    version: '2026-02',
  });
  assert.equal(classifyStart(failed(400, 'bad_input', { reason: 'terms_not_accepted' })).kind, 'terms_required');
  assert.equal(classifyStart(failed(409, 'conflict', { variant_id: 'v1' })).kind, 'changed');
  assert.equal(classifyStart(failed(409, 'conflict')).kind, 'conflict');
  assert.equal(classifyStart(failed(409, 'idempotency_in_flight')).kind, 'in_flight');
  assert.equal(classifyStart(failed(503, 'unavailable')).kind, 'unavailable');
  assert.deepEqual(classifyStart(failed(500, 'internal_error')), { kind: 'error', requestId: 'req_1' });
  assert.equal(JSON.stringify(classifyStart(failed(500, 'internal_error'))).includes('server text'), false);
});

test('complete answers map to kinds', () => {
  assert.equal(classifyComplete({ ok: true, status: 201, body: { number: 'ORD-000001' } }).kind, 'placed');
  assert.deepEqual(
    classifyComplete({
      ok: true,
      status: 202,
      body: {
        state: 'session_open',
        status: 'requires_action',
        code: '3ds',
        redirect_url: 'https://3ds.pay.example/x',
      },
    }).kind,
    'pending',
  );
  assert.equal(classifyComplete({ ok: false, status: 402, error: { code: 'card_declined' } }).kind, 'declined');
  assert.equal(
    classifyComplete({ ok: false, status: 409, error: { code: 'conflict', details: { reason: 'amount_mismatch' } } })
      .kind,
    'changed',
  );
});

test('a hostile redirect url is dropped', () => {
  const allowed = { frame_src: ['https://3ds.pay.example'], script_src: ['https://js.pay.example'] };
  assert.equal(
    safeRedirectUrl('https://3ds.pay.example/challenge?x=1', allowed),
    'https://3ds.pay.example/challenge?x=1',
  );
  for (const bad of [
    'https://evil.example/x',
    'http://3ds.pay.example/x',
    'javascript:alert(1)',
    '//3ds.pay.example/x',
    'https://u:p@3ds.pay.example/x',
    null,
    42,
  ]) {
    assert.equal(safeRedirectUrl(bad, allowed), null, String(bad));
  }
});
