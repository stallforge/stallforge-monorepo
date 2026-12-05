import assert from 'node:assert/strict';
import test from 'node:test';
import { ACK_TEXT, tlsFindings, validateConnectionInput } from '../../src/database/tls-policy.mjs';

test('validateConnectionInput defaults to verify-full and refuses TLS params in the URL', () => {
  const ok = validateConnectionInput({
    owner_url: 'postgres://owner:secret@127.0.0.1:5432/db',
    runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
  });
  assert.equal(ok.descriptor.tls_mode, 'verify-full');
  assert.equal(ok.summary.unverified, false);
  assert.throws(
    () =>
      validateConnectionInput({
        owner_url: 'postgres://owner:secret@127.0.0.1:5432/db?sslmode=require',
        runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
      }),
    (error) => error.code === 'bad_input' && error.details?.reason === 'tls_in_url',
  );
});

test('encrypted-unverified needs the exact acknowledgement text', () => {
  assert.throws(
    () =>
      validateConnectionInput({
        owner_url: 'postgres://owner:secret@127.0.0.1:5432/db',
        runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
        tls_mode: 'encrypted-unverified',
        acknowledge_unverified: true,
        acknowledgement: 'wrong',
      }),
    (error) => error.details?.reason === 'acknowledgement_required',
  );
  const ok = validateConnectionInput({
    owner_url: 'postgres://owner:secret@127.0.0.1:5432/db',
    runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
    tls_mode: 'encrypted-unverified',
    acknowledge_unverified: true,
    acknowledgement: ACK_TEXT,
  });
  assert.deepEqual(ok.warnings, ['database-tls-unverified']);
  assert.equal(ok.descriptor.acknowledge_unverified, true);
});

test('plain-local refuses a dotted host name', () => {
  assert.throws(
    () =>
      validateConnectionInput({
        owner_url: 'postgres://owner:secret@db.example:5432/db',
        runtime_url: 'postgres://rt:secret@db.example:5432/db',
        tls_mode: 'plain-local',
      }),
    (error) => error.details?.reason === 'plain_not_local',
  );
  const ok = validateConnectionInput({
    owner_url: 'postgres://owner:secret@127.0.0.1:5432/db',
    runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
    tls_mode: 'plain-local',
  });
  assert.equal(ok.descriptor.local, true);
});

test('tlsFindings offers pin_ca and unverified for self-signed chain errors', () => {
  const findings = tlsFindings({ tls_error_code: 'SELF_SIGNED_CERT_IN_CHAIN' });
  assert.equal(findings.code, 'SELF_SIGNED_CERT_IN_CHAIN');
  assert.deepEqual(
    findings.choices.map((c) => c.id),
    ['pin_ca', 'unverified'],
  );
  assert.equal(tlsFindings({}), null);
});

test('summary never holds a host', () => {
  const ok = validateConnectionInput({
    owner_url: 'postgres://owner:secret@127.0.0.1:5432/db',
    runtime_url: 'postgres://rt:secret@127.0.0.1:5432/db',
  });
  assert.equal(JSON.stringify(ok.summary).includes('127.0.0.1'), false);
});
