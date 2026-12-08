// Registry chain verifier. Runs on Node 24.15 and Node 26 in CI (raw Ed25519 JWK import).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { REASONS, verifyChain } from '../src/registry/chain.mjs';
import { fingerprint, publicKeyFromRaw } from '../src/registry/keys.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function rawPublicBase64(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function pair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey, privateKey, publicBase64: rawPublicBase64(publicKey) };
}

function sign(bytes, privateKey) {
  return crypto.sign(null, bytes, privateKey).toString('base64');
}

function fixture(overrides = {}) {
  const root = pair();
  const signing = pair();
  const now = new Date('2027-01-10T12:00:00.000Z');
  const cert = {
    format: 1,
    key_id: 'ci-2027-01',
    public_key: signing.publicBase64,
    root_key_id: 'root-a',
    not_before: '2027-01-01T00:00:00.000Z',
    expires_at: '2027-04-01T00:00:00.000Z',
  };
  const index = {
    format: 1,
    version: 12,
    issued_at: '2027-01-04T00:00:00.000Z',
    expires_at: '2027-01-18T00:00:00.000Z',
    signing_key_id: 'ci-2027-01',
    plugins: [],
    revoked: [],
  };
  const certBytes = Buffer.from(`${JSON.stringify(cert)}\n`, 'utf8');
  const indexBytes = Buffer.from(`${JSON.stringify(index)}\n`, 'utf8');
  const rootKeys = [
    {
      id: 'root-a',
      public_key: root.publicBase64,
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_until: null,
    },
  ];
  return {
    root,
    signing,
    now,
    cert,
    index,
    certBytes,
    indexBytes,
    certSig: sign(certBytes, root.privateKey),
    indexSig: sign(indexBytes, signing.privateKey),
    rootKeys,
    ...overrides,
  };
}

test('REASONS lists every machine refusal in order', () => {
  assert.deepEqual(
    [...REASONS],
    [
      'no_root_key',
      'unsigned',
      'bad_format',
      'unknown_root_key',
      'root_key_not_valid',
      'bad_root_signature',
      'cert_not_yet_valid',
      'cert_expired',
      'bad_index_signature',
      'key_mismatch',
      'index_expired',
      'index_not_yet_valid',
      'index_older',
    ],
  );
  assert.ok(Object.isFrozen(REASONS));
});

test('a signed fixture index verifies through the chain', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
    lastVersion: 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.index.version, 12);
  assert.equal(result.cert.key_id, 'ci-2027-01');
  assert.equal(result.root_key_id, 'root-a');
});

test('empty root list refuses with no_root_key', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: [],
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no_root_key');
});

test('missing signature refuses with unsigned', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: null,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unsigned');
});

test('unknown root key id refuses with unknown_root_key', () => {
  const f = fixture();
  const cert = { ...f.cert, root_key_id: 'root-missing' };
  const certBytes = Buffer.from(`${JSON.stringify(cert)}\n`, 'utf8');
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes,
    certSig: sign(certBytes, f.root.privateKey),
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unknown_root_key');
});

test('root key window excluding certificate start refuses with root_key_not_valid', () => {
  const f = fixture();
  const rootKeys = [
    {
      id: 'root-a',
      public_key: f.root.publicBase64,
      valid_from: '2027-02-01T00:00:00.000Z',
      valid_until: null,
    },
  ];
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'root_key_not_valid');
});

test('certificate signed by another key refuses with bad_root_signature', () => {
  const f = fixture();
  const other = pair();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: sign(f.certBytes, other.privateKey),
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bad_root_signature');
});

test('clock before not_before refuses with cert_not_yet_valid', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: new Date('2026-12-31T00:00:00.000Z'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cert_not_yet_valid');
});

test('clock at or after expires_at refuses with cert_expired', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: new Date('2027-04-01T00:00:00.000Z'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cert_expired');
});

test('one flipped byte in the index refuses with bad_index_signature', () => {
  const f = fixture();
  const tampered = Buffer.from(f.indexBytes);
  const marker = Buffer.from('"version":12', 'utf8');
  const at = tampered.indexOf(marker);
  assert.ok(at >= 0);
  // Flip a digit so JSON stays valid while the signed bytes change.
  const digit = at + marker.indexOf('2');
  tampered[digit] = tampered[digit] === 0x32 ? 0x33 : 0x32;
  assert.equal(JSON.parse(tampered.toString('utf8')).format, 1);
  const result = verifyChain({
    indexBytes: tampered,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bad_index_signature');
});

test('re-indented index bytes refuse with bad_index_signature', () => {
  const f = fixture();
  const reindented = Buffer.from(`${JSON.stringify(f.index, null, 4)}\n`, 'utf8');
  assert.notEqual(Buffer.compare(reindented, f.indexBytes), 0);
  const result = verifyChain({
    indexBytes: reindented,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bad_index_signature');
});

test('signing_key_id mismatch refuses with key_mismatch', () => {
  const f = fixture();
  const index = { ...f.index, signing_key_id: 'other-ci' };
  const indexBytes = Buffer.from(`${JSON.stringify(index)}\n`, 'utf8');
  const result = verifyChain({
    indexBytes,
    indexSig: sign(indexBytes, f.signing.privateKey),
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'key_mismatch');
});

test('expired index refuses with index_expired', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: new Date('2027-01-18T00:00:00.000Z'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'index_expired');
});

test('index issued more than five minutes ahead refuses with index_not_yet_valid', () => {
  const f = fixture();
  const index = {
    ...f.index,
    issued_at: '2027-01-10T12:10:00.000Z',
    expires_at: '2027-01-24T12:10:00.000Z',
  };
  const indexBytes = Buffer.from(`${JSON.stringify(index)}\n`, 'utf8');
  const result = verifyChain({
    indexBytes,
    indexSig: sign(indexBytes, f.signing.privateKey),
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'index_not_yet_valid');
});

test('lastVersion above the index version refuses with index_older', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
    lastVersion: 13,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'index_older');
});

test('lastVersion equal to the index version passes', () => {
  const f = fixture();
  const result = verifyChain({
    indexBytes: f.indexBytes,
    indexSig: f.indexSig,
    certBytes: f.certBytes,
    certSig: f.certSig,
    rootKeys: f.rootKeys,
    now: f.now,
    lastVersion: 12,
  });
  assert.equal(result.ok, true);
});

test('certificate signed by either of two root keys verifies; removing the signer fails', () => {
  const rootA = pair();
  const rootB = pair();
  const signing = pair();
  const now = new Date('2027-01-10T12:00:00.000Z');
  const cert = {
    format: 1,
    key_id: 'ci-2027-01',
    public_key: signing.publicBase64,
    root_key_id: 'root-b',
    not_before: '2027-01-01T00:00:00.000Z',
    expires_at: '2027-04-01T00:00:00.000Z',
  };
  const index = {
    format: 1,
    version: 1,
    issued_at: '2027-01-04T00:00:00.000Z',
    expires_at: '2027-01-18T00:00:00.000Z',
    signing_key_id: 'ci-2027-01',
    plugins: [],
    revoked: [],
  };
  const certBytes = Buffer.from(`${JSON.stringify(cert)}\n`, 'utf8');
  const indexBytes = Buffer.from(`${JSON.stringify(index)}\n`, 'utf8');
  const both = [
    { id: 'root-a', public_key: rootA.publicBase64, valid_from: null, valid_until: null },
    { id: 'root-b', public_key: rootB.publicBase64, valid_from: null, valid_until: null },
  ];
  const ok = verifyChain({
    indexBytes,
    indexSig: sign(indexBytes, signing.privateKey),
    certBytes,
    certSig: sign(certBytes, rootB.privateKey),
    rootKeys: both,
    now,
  });
  assert.equal(ok.ok, true);
  const onlyA = verifyChain({
    indexBytes,
    indexSig: sign(indexBytes, signing.privateKey),
    certBytes,
    certSig: sign(certBytes, rootB.privateKey),
    rootKeys: [both[0]],
    now,
  });
  assert.equal(onlyA.ok, false);
  assert.equal(onlyA.reason, 'unknown_root_key');
});

test('fingerprint is sixteen groups of four hex characters for a fixed key', () => {
  const bytes = Buffer.alloc(32, 0x11);
  const base64 = bytes.toString('base64');
  const expected = crypto
    .createHash('sha256')
    .update(bytes)
    .digest('hex')
    .match(/.{1,4}/g)
    .slice(0, 16)
    .join(' ');
  assert.equal(fingerprint(base64), expected);
  assert.match(fingerprint(base64), /^([0-9a-f]{4} ){15}[0-9a-f]{4}$/);
  assert.equal(publicKeyFromRaw(base64).asymmetricKeyType, 'ed25519');
});

test('chain and keys modules do not read process.env', () => {
  for (const name of ['chain.mjs', 'keys.mjs']) {
    const text = fs.readFileSync(path.join(here, '../src/registry', name), 'utf8');
    assert.equal(text.includes('process.env'), false, name);
  }
});
