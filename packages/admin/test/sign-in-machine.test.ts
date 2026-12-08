import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL, MAX_CODE_ATTEMPTS, next, type SignInState } from '../src/auth/sign-in-machine.ts';

const SESSION = { identity: { id: 'u' }, expires_at: '2030-01-01T00:00:00.000Z', token: 't' };
const verify: SignInState = { step: 'verify', challenge: 'c'.repeat(43), methods: ['totp', 'recovery'], attempts: 0 };
const answer = (status: number, body: unknown, extra = {}) => ({ type: 'answer' as const, status, body, ...extra });

test('a normal session answer is done', () => assert.deepEqual(next(INITIAL, answer(200, SESSION)), { step: 'done' }));
test('an MFA challenge moves to verify with the offered methods', () =>
  assert.deepEqual(
    next(
      INITIAL,
      answer(200, { mfa_required: true, challenge: 'abc', expires_at: 'x', methods: ['totp', 'recovery', 'sms'] }),
    ),
    { step: 'verify', challenge: 'abc', methods: ['totp', 'recovery'], attempts: 0 },
  ));
test('a challenge with no usable method keeps the step and reports network', () =>
  assert.deepEqual(next(INITIAL, answer(200, { mfa_required: true, challenge: 'abc', methods: ['sms'] })), {
    step: 'credentials',
    error: 'network',
  }));
test('a limited session moves to enrollment (documented shape and the scope shape)', () => {
  assert.deepEqual(next(INITIAL, answer(200, { ...SESSION, mfa: { enroll_required: true } })), { step: 'enroll' });
  assert.deepEqual(next(INITIAL, answer(200, { scope: 'enroll', token: 't' })), { step: 'enroll' });
});
test('401 is bad credentials, the same for every account', () =>
  assert.deepEqual(next(INITIAL, answer(401, { error: { code: 'unauthenticated' } })), {
    step: 'credentials',
    error: 'bad_credentials',
  }));
test('429 is locked and carries the wait', () =>
  assert.deepEqual(next(INITIAL, answer(429, {}, { retryAfterSeconds: 90 })), {
    step: 'credentials',
    error: 'locked',
    retryAfterSeconds: 90,
  }));
test('403 with the address reason is ip_denied with the address', () =>
  assert.deepEqual(
    next(
      INITIAL,
      answer(403, { error: { code: 'forbidden', details: { reason: 'ip_not_allowed', address: '203.0.113.9' } } }),
    ),
    { step: 'credentials', error: 'ip_denied', address: '203.0.113.9' },
  ));
test('403 for any other reason is not shown as an address refusal', () =>
  assert.deepEqual(next(INITIAL, answer(403, { error: { code: 'forbidden' } })), {
    step: 'credentials',
    error: 'network',
  }));
test('malformed bodies keep the step and report network', () => {
  for (const body of [null, 'html', [], 42, {}, { expires_at: 5 }])
    assert.deepEqual(next(INITIAL, answer(200, body)), { step: 'credentials', error: 'network' });
});
test('5xx and status 0 report network', () => {
  for (const s of [0, 500, 503])
    assert.deepEqual(next(INITIAL, answer(s, {})), { step: 'credentials', error: 'network' });
});
test('a correct code is done', () =>
  assert.deepEqual(next(verify, { type: 'code-answer', status: 200, body: SESSION }), { step: 'done' }));
test('a wrong code counts and the fifth ends the challenge', () => {
  let s: SignInState = verify;
  for (let i = 1; i < MAX_CODE_ATTEMPTS; i += 1) {
    s = next(s, { type: 'code-answer', status: 401, body: {} });
    assert.equal(s.step === 'verify' && s.error, 'bad_code');
  }
  assert.deepEqual(next(s, { type: 'code-answer', status: 401, body: {} }), { step: 'credentials', error: 'expired' });
});
test('a locked account keeps the verify step with the wait', () =>
  assert.deepEqual(next(verify, { type: 'code-answer', status: 429, body: {}, retryAfterSeconds: 600 }), {
    ...verify,
    error: 'locked',
    retryAfterSeconds: 600,
  }));
test('enrollment: setup answer, then recovery codes, then done once saved', () => {
  let s = next(
    { step: 'enroll' },
    {
      type: 'enroll-answer',
      status: 200,
      body: { secret: 'JBSW', otpauth_uri: 'otpauth://totp/x', account: 'a@b.test' },
    },
  );
  assert.deepEqual(s, { step: 'enroll', setup: { secret: 'JBSW', uri: 'otpauth://totp/x', account: 'a@b.test' } });
  s = next(s, {
    type: 'enroll-answer',
    status: 200,
    body: { recovery_codes: ['aaaaa-bbbbb'], session_upgraded: true },
  });
  assert.deepEqual(s, { step: 'enroll', recovery: ['aaaaa-bbbbb'] });
  assert.deepEqual(next(s, { type: 'recovery-saved' }), { step: 'done' });
});
test('recovery-saved before any codes exist does nothing', () =>
  assert.deepEqual(next({ step: 'enroll' }, { type: 'recovery-saved' }), { step: 'enroll' }));
test('a wrong confirmation code keeps the setup on screen', () => {
  const s: SignInState = { step: 'enroll', setup: { secret: 's', uri: 'u', account: 'a' } };
  assert.deepEqual(next(s, { type: 'enroll-answer', status: 400, body: {} }), { ...s, error: 'bad_code' });
});
test('an answer for another step changes nothing, restart returns to credentials', () => {
  assert.equal(next(verify, answer(200, SESSION)), verify);
  assert.deepEqual(next(verify, { type: 'restart' }), INITIAL);
});
test('tokenOf reads the token from a 200 answer only', async () => {
  const { tokenOf } = await import('../src/auth/sign-in-machine.ts');
  assert.equal(tokenOf(200, SESSION), 't');
  assert.equal(tokenOf(200, { mfa_required: true, challenge: 'c' }), null);
  assert.equal(tokenOf(401, SESSION), null);
  assert.equal(tokenOf(200, null), null);
});
