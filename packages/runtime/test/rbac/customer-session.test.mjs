import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { hashToken } from '../../src/crypto/tokens.mjs';
import { CUSTOMER_ACTOR_TYPE, createCustomerSessions } from '../../src/rbac/customer-session.mjs';

function fixedBytes(chunks) {
  let i = 0;
  return (n) => {
    const next = chunks[i++];
    if (next === undefined || next.length !== n) throw new Error(`unexpected randomBytes(${n}) call ${i}`);
    return Buffer.from(next);
  };
}

test('issue returns sfc_<id>.<secret> and a record whose secret_hash is the hash; the secret is absent from the record', () => {
  const idBytes = Buffer.alloc(16, 1);
  const secretBytes = Buffer.alloc(32, 2);
  const sessions = createCustomerSessions({
    randomBytes: fixedBytes([idBytes, secretBytes]),
    clock: () => new Date('2030-01-01T00:00:00.000Z'),
  });
  const { token, record } = sessions.issue({ customer_id: 'cust-1', ttl_seconds: 3600 });
  const secret = secretBytes.toString('base64url');
  const id = idBytes.toString('base64url');
  assert.equal(token, `sfc_${id}.${secret}`);
  assert.equal(record.id, id);
  assert.equal(record.customer_id, 'cust-1');
  assert.equal(record.secret_hash, hashToken(secret));
  assert.equal(record.expires_at, '2030-01-01T01:00:00.000Z');
  assert.equal(record.revoked_at, null);
  assert.equal(Object.hasOwn(record, 'secret'), false);
  assert.ok(!JSON.stringify(record).includes(secret), 'the secret must not appear in the record');
});

test('verify returns the customer actor only when id, hash and expiry match; every failure is null', () => {
  const sessions = createCustomerSessions({
    randomBytes: crypto.randomBytes,
    clock: () => new Date('2030-01-01T00:00:00.000Z'),
  });
  const { token, record } = sessions.issue({ customer_id: 'cust-42', ttl_seconds: 60 });
  const now = new Date('2030-01-01T00:00:30.000Z');
  assert.deepEqual(sessions.verify(token, record, now), { type: CUSTOMER_ACTOR_TYPE, id: 'cust-42' });

  assert.equal(sessions.verify(token, { ...record, id: 'other' }, now), null);
  assert.equal(sessions.verify(token, { ...record, secret_hash: hashToken('wrong') }, now), null);
  assert.equal(sessions.verify(token, { ...record, expires_at: '2030-01-01T00:00:01.000Z' }, now), null);
  assert.equal(sessions.verify(token, sessions.revoke(record), now), null);
});

test('malformed tokens return null and never throw', () => {
  const sessions = createCustomerSessions();
  const record = {
    id: 'abc',
    customer_id: 'cust',
    secret_hash: hashToken('x'),
    expires_at: '2099-01-01T00:00:00.000Z',
    revoked_at: null,
  };
  for (const bad of [
    '',
    'no-prefix.secret',
    'sfc_only',
    'sfc_.secret',
    'sfc_id.',
    'sfc_id.too.many.parts',
    'SFC_id.secret',
    null,
    12,
  ]) {
    assert.equal(sessions.verify(bad, record, new Date()), null, String(bad));
  }
});

test('revoke returns a copy marked revoked; a revoked record never verifies', () => {
  const sessions = createCustomerSessions({
    clock: () => new Date('2030-06-01T12:00:00.000Z'),
  });
  const { token, record } = sessions.issue({ customer_id: 'cust-9', ttl_seconds: 120 });
  const revoked = sessions.revoke(record);
  assert.notEqual(revoked, record);
  assert.equal(record.revoked_at, null);
  assert.equal(revoked.revoked_at, '2030-06-01T12:00:00.000Z');
  assert.equal(sessions.verify(token, revoked, new Date('2030-06-01T12:00:01.000Z')), null);
});

test('CUSTOMER_ACTOR_TYPE is customer and distinct from staff actor types', () => {
  assert.equal(CUSTOMER_ACTOR_TYPE, 'customer');
  for (const type of ['staff', 'team', 'api-key', 'partner']) {
    assert.notEqual(CUSTOMER_ACTOR_TYPE, type);
  }
});
