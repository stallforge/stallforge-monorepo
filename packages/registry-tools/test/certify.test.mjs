import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseCertificate } from '#contracts/src/registry/index-format.mjs';
import { certifySigningKey, keysCertify } from '../src/certify.mjs';
import { generateKeyFiles } from '../src/keys.mjs';
import { rmTree, tempDir } from './helpers.mjs';

function setupPairs() {
  const root = tempDir();
  const rootOut = path.join(root, 'root');
  const signingOut = path.join(root, 'signing');
  const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
  const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-key' });
  return { root, rootOut, signingOut, rootPair, signingPair };
}

test('keys certify refuses days above 100 or below 1', () => {
  const ctx = setupPairs();
  try {
    const pem = fs.readFileSync(path.join(ctx.rootOut, 'root-a.private.pem'), 'utf8');
    assert.throws(
      () =>
        certifySigningKey({
          rootKeyPem: pem,
          rootId: 'root-a',
          signingPublic: ctx.signingPair.publicKey,
          keyId: 'ci-2027-01',
          days: 101,
          out: path.join(ctx.root, 'bad'),
        }),
      /1 to 100/,
    );
    assert.throws(
      () =>
        certifySigningKey({
          rootKeyPem: pem,
          rootId: 'root-a',
          signingPublic: ctx.signingPair.publicKey,
          keyId: 'ci-2027-01',
          days: 0,
          out: path.join(ctx.root, 'bad2'),
        }),
      /1 to 100/,
    );
  } finally {
    rmTree(ctx.root);
  }
});

test('keys certify refuses a signing public key that is not 32 raw bytes', () => {
  const ctx = setupPairs();
  try {
    const pem = fs.readFileSync(path.join(ctx.rootOut, 'root-a.private.pem'), 'utf8');
    assert.throws(
      () =>
        certifySigningKey({
          rootKeyPem: pem,
          rootId: 'root-a',
          signingPublic: Buffer.alloc(16, 1).toString('base64'),
          keyId: 'ci-2027-01',
          days: 90,
          out: path.join(ctx.root, 'bad'),
        }),
      /32 raw bytes/,
    );
  } finally {
    rmTree(ctx.root);
  }
});

test('keys certify writes not_before from the clock and a certificate parseCertificate accepts', () => {
  const ctx = setupPairs();
  const now = new Date('2027-02-01T00:00:00.000Z');
  try {
    const pem = fs.readFileSync(path.join(ctx.rootOut, 'root-a.private.pem'), 'utf8');
    const out = path.join(ctx.root, 'cert');
    const result = certifySigningKey({
      rootKeyPem: pem,
      rootId: 'root-a',
      signingPublic: ctx.signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 90,
      out,
      now,
    });
    assert.equal(result.cert.not_before, now.toISOString());
    assert.equal(result.cert.expires_at, new Date(now.getTime() + 90 * 86_400_000).toISOString());
    const parsed = parseCertificate(fs.readFileSync(result.certPath));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.cert.key_id, 'ci-2027-01');
    assert.ok(fs.existsSync(result.sigPath));
  } finally {
    rmTree(ctx.root);
  }
});

test('keys certify command reads files and writes the certificate pair', () => {
  const ctx = setupPairs();
  const now = new Date('2027-02-01T00:00:00.000Z');
  try {
    const out = path.join(ctx.root, 'cert');
    const result = keysCertify(
      {
        'root-key': path.join(ctx.rootOut, 'root-a.private.pem'),
        'root-id': 'root-a',
        'signing-public': path.join(ctx.signingOut, 'ci-key.public.txt'),
        'key-id': 'ci-2027-01',
        days: '30',
        out,
      },
      { now },
    );
    assert.equal(result.code, 0);
    assert.equal(parseCertificate(fs.readFileSync(path.join(out, 'signing-key.json'))).ok, true);
  } finally {
    rmTree(ctx.root);
  }
});
