import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { adminSession, boot } from '../../runtime/test/kernel/helpers.mjs'; // VERIFY: the admin boundary scan allows a test import of runtime test helpers
import { parseEntry } from '../src/pages/security/ip-model.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text.replace(/[\s=]/g, '').toUpperCase()) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 with SHA-1, 6 digits and 30 second steps. Written for the test on purpose; it does not import the runtime module. */
export function totp(secretBase32, atMs = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 1000 / 30)));
  const mac = crypto.createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

function client(h) {
  const seen = [];
  const call = async (method, route, { body, token, idempotency = false } = {}) => {
    const headers = {};
    if (idempotency || (body !== undefined && method !== 'GET' && method !== 'DELETE')) {
      headers['idempotency-key'] = crypto.randomUUID();
    }
    const res = await h.call(method, route, {
      ...(body === undefined ? {} : { body }),
      token,
      headers,
    });
    const text = await res.text();
    seen.push({ route, text });
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { call, seen };
}

test('a member enrolls with a computed code, manages sessions and the factor is required next time', async (t) => {
  const h = await boot(t);
  const { call, seen } = client(h);
  const { email, password, token } = await adminSession(h);

  const second = await call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
  assert.equal(second.status, 200);
  const list = await call('GET', '/api/auth/sessions', { token });
  assert.ok(list.body.sessions.length >= 2);
  assert.equal(list.body.sessions.filter((s) => s.current).length, 1);

  const begun = await call('POST', '/api/mfa/totp/begin', { token });
  assert.equal(begun.status, 200);
  const secret = begun.body.secret;
  assert.match(begun.body.otpauth_uri, /^otpauth:\/\/totp\//);
  const confirmed = await call('POST', '/api/mfa/totp/confirm', { token, body: { code: totp(secret) } });
  assert.equal(confirmed.status, 200);
  const codes = confirmed.body.recovery_codes;
  assert.equal(codes.length, 10);
  assert.ok(codes.every((c) => /^[a-z0-9]{5}-[a-z0-9]{5}$/.test(c))); // VERIFY: alphabet from the recovery code generator

  // After completion neither the secret nor a code appears in any later answer.
  const mark = seen.length;
  await call('GET', '/api/mfa', { token });
  await call('GET', '/api/auth/sessions', { token });
  const later = seen
    .slice(mark)
    .map((entry) => entry.text)
    .join('\n');
  assert.equal(later.includes(secret), false);
  for (const code of codes) assert.equal(later.includes(code), false);

  // End one other session, then all others.
  const other = (await call('GET', '/api/auth/sessions', { token })).body.sessions.find((s) => !s.current);
  assert.equal((await call('DELETE', `/api/auth/sessions/${other.id}`, { token })).status, 204);
  assert.equal((await call('POST', '/api/auth/sessions/revoke-others', { token, idempotency: true })).status, 200);
  assert.equal((await call('GET', '/api/auth/sessions', { token: second.body.token })).status, 401);

  // The next sign-in needs the second factor and issues no session before it.
  const challenge = await call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
  assert.equal(challenge.body.mfa_required, true);
  assert.equal(challenge.body.token, undefined);
  const verified = await call('POST', '/api/auth/mfa/verify', {
    body: { challenge: challenge.body.challenge, recovery_code: codes[0], mode: 'bearer' },
  });
  assert.equal(verified.status, 200);
  assert.equal(typeof verified.body.token, 'string');

  // Turning the factor off needs a current code. A TOTP step is accepted once, so the next step is used;
  // VERIFY the accepted window with the MFA plan.
  const off = await call('DELETE', '/api/mfa/totp', {
    token: verified.body.token,
    body: { code: totp(secret, Date.now() + 30_000) },
  });
  assert.equal(off.status, 204);
});

test('the allow-list refuses a list that leaves the caller out and the client grammar matches the server', async (t) => {
  const h = await boot(t);
  const { call } = client(h);
  const { token } = await adminSession(h);
  const current = await call('GET', '/api/security/ip-allowlist', { token });
  assert.equal(current.status, 200);
  const mine = current.body.your_address;

  const refused = await call('PUT', '/api/security/ip-allowlist', { token, body: { entries: ['198.51.100.0/24'] } });
  assert.equal(refused.status, 412); // VERIFY: precondition_failed maps to 412 in the code list; the plan text says 409
  assert.match(JSON.stringify(refused.body), new RegExp(mine.replaceAll('.', '\\.')));

  const accepted = ['203.0.113.0/24', '2001:db8::/32', '::ffff:203.0.113.9'];
  const rejected = ['example.com', '203.0.113.256', '203.0.113.0/33', '203.0.113.9:443'];
  for (const entry of accepted) {
    assert.notEqual(parseEntry(entry), null, entry);
    assert.equal(
      (await call('PUT', '/api/security/ip-allowlist', { token, body: { entries: [mine, entry] } })).status,
      200,
      entry,
    );
  }
  for (const entry of rejected) {
    assert.equal(parseEntry(entry), null, entry);
    assert.equal(
      (await call('PUT', '/api/security/ip-allowlist', { token, body: { entries: [mine, entry] } })).status,
      400,
      entry,
    );
  }
  assert.equal((await call('PUT', '/api/security/ip-allowlist', { token, body: { entries: [] } })).status, 200);
});
