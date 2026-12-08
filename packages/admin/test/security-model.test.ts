import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import type { SessionRow } from '../src/pages/security/model.ts';
import {
  deviceLabel,
  downloadOnce,
  groupCode,
  initialEnroll,
  nextEnroll,
  orderSessions,
  othersCount,
} from '../src/pages/security/model.ts';

const row = (id: string, last: string, current = false): SessionRow => ({
  id,
  created_at: last,
  last_seen_at: last,
  expires_at: '2027-01-01T00:00:00Z',
  address: '203.0.113.9',
  device: 'Firefox on Linux',
  current,
});

test('the current session comes first, then newest activity', () => {
  const out = orderSessions([
    row('a', '2026-12-01T10:00:00Z'),
    row('b', '2026-12-05T10:00:00Z'),
    row('c', '2026-12-02T10:00:00Z', true),
  ]);
  assert.deepEqual(
    out.map((r) => r.id),
    ['c', 'b', 'a'],
  );
});
test('othersCount never counts the current session', () => {
  assert.equal(othersCount([row('a', '2026-12-01T10:00:00Z', true), row('b', '2026-12-01T10:00:00Z')]), 1);
});
test('device text is plain text with markup characters removed, and unknown has a fallback', () => {
  assert.equal(deviceLabel('<b>Chrome</b> on Mac', 'Unknown device'), 'bChrome/b on Mac');
  assert.equal(deviceLabel(null, 'Unknown device'), 'Unknown device');
  assert.equal(deviceLabel('   ', 'Unknown device'), 'Unknown device');
});

const begun = {
  status: 200,
  body: { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP', account: 'a@b.test' },
};
test('begin moves to the key step and keeps the setup', () => {
  const s = nextEnroll(initialEnroll, { type: 'begun', ...begun });
  assert.equal(s.step, 'key');
  assert.equal(s.setup?.secret, 'JBSWY3DPEHPK3PXP');
});
test('a wrong code keeps the step and sets bad_code; a 429 sets limited', () => {
  const key = nextEnroll(nextEnroll(initialEnroll, { type: 'begun', ...begun }), { type: 'show-confirm' });
  assert.equal(nextEnroll(key, { type: 'confirmed', status: 400, body: {} }).error, 'bad_code');
  assert.equal(nextEnroll(key, { type: 'confirmed', status: 429, body: {} }).error, 'limited');
  assert.equal(nextEnroll(key, { type: 'confirmed', status: 400, body: {} }).step, 'confirm');
});
test('a malformed body keeps the step and sets network', () => {
  assert.equal(nextEnroll(initialEnroll, { type: 'begun', status: 200, body: 'nope' }).error, 'network');
});
test('confirming drops the secret and keeps only the recovery codes', () => {
  let s = nextEnroll(initialEnroll, { type: 'begun', ...begun });
  s = nextEnroll(s, { type: 'show-confirm' });
  s = nextEnroll(s, { type: 'confirmed', status: 200, body: { recovery_codes: ['abcdefghjk'] } });
  assert.equal(s.step, 'recovery');
  assert.equal(s.setup, null);
  assert.equal(JSON.stringify(s).includes('JBSWY3DPEHPK3PXP'), false);
});
test('done needs the saved confirmation and then clears the codes', () => {
  let s = nextEnroll(nextEnroll(nextEnroll(initialEnroll, { type: 'begun', ...begun }), { type: 'show-confirm' }), {
    type: 'confirmed',
    status: 200,
    body: { recovery_codes: ['abcdefghjk'] },
  });
  assert.equal(nextEnroll(s, { type: 'finish' }).step, 'recovery');
  s = nextEnroll(s, { type: 'saved', value: true });
  const done = nextEnroll(s, { type: 'finish' });
  assert.equal(done.step, 'done');
  assert.equal(done.recovery, null);
});
test('codes are shown as two groups of five', () => {
  assert.equal(groupCode('abcdefghjk'), 'abcde-fghjk');
  assert.equal(groupCode('abcde-fghjk'), 'abcde-fghjk');
});
test('the download URL is revoked even when the click throws', () => {
  const calls: string[] = [];
  const api = { createObjectURL: () => 'blob:x', revokeObjectURL: (u: string) => calls.push(`revoke ${u}`) };
  assert.throws(() =>
    downloadOnce('t', api, () => {
      throw new Error('boom');
    }),
  );
  assert.deepEqual(calls, ['revoke blob:x']);
});

test('the enrollment and QR views touch no storage, address bar or console', () => {
  for (const file of ['../src/pages/security/mfa-enroll.tsx', '../src/security/qr-svg.tsx', '../src/security/qr.ts']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const word of ['localStorage', 'sessionStorage', 'console', 'location', 'history', 'announce']) {
      assert.equal(source.includes(word), false, `${file} uses ${word}`);
    }
  }
  const qr = fs.readFileSync(new URL('../src/security/qr.ts', import.meta.url), 'utf8');
  const code = qr
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  for (const word of ['http', 'fetch', 'XMLHttpRequest', 'import(']) assert.equal(code.includes(word), false, word);
  const svg = fs.readFileSync(new URL('../src/security/qr-svg.tsx', import.meta.url), 'utf8');
  for (const word of ['dangerouslySetInnerHTML', 'foreignObject', 'style=', '<image'])
    assert.equal(svg.includes(word), false, word);
});
