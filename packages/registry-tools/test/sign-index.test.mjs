import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { verifyChain } from '#contracts/src/registry/chain.mjs';
import { buildIndex } from '../src/build-index.mjs';
import { certifySigningKey } from '../src/certify.mjs';
import { generateKeyFiles } from '../src/keys.mjs';
import { signIndex } from '../src/sign-index.mjs';
import { verifyIndex } from '../src/verify-index.mjs';
import { pluginEntry, rmTree, rootKeysDocument, tempDir, writeJson } from './helpers.mjs';

test('end to end: generate, certify, build, sign and verifyChain ok', () => {
  const root = tempDir();
  const now = new Date('2027-01-10T12:00:00.000Z');
  try {
    const rootOut = path.join(root, 'root-keys');
    const signingOut = path.join(root, 'signing-keys');
    const certOut = path.join(root, 'cert');
    const indexOut = path.join(root, 'index');
    fs.mkdirSync(indexOut, { recursive: true });

    const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
    const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-2027-01' });
    const certified = certifySigningKey({
      rootKeyPem: fs.readFileSync(path.join(rootOut, 'root-a.private.pem'), 'utf8'),
      rootId: 'root-a',
      signingPublic: signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 90,
      out: certOut,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });

    const entries = [
      pluginEntry({ name: 'payment-x', version: '1.2.0' }),
      pluginEntry({ name: 'shipping-y', version: '0.3.1', type: 'shipping' }),
    ];
    const { bytes } = buildIndex({
      entries,
      previous: null,
      now,
      signingKeyId: 'ci-2027-01',
      lifetimeDays: 14,
    });
    const indexPath = path.join(indexOut, 'index.json');
    fs.writeFileSync(indexPath, bytes);
    fs.copyFileSync(certified.certPath, path.join(indexOut, 'signing-key.json'));
    fs.copyFileSync(certified.sigPath, path.join(indexOut, 'signing-key.json.sig'));

    const rootKeysPath = path.join(root, 'root-keys.json');
    writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));

    const signed = signIndex({
      indexPath,
      signingKeyPem: fs.readFileSync(path.join(signingOut, 'ci-2027-01.private.pem'), 'utf8'),
      certPath: path.join(indexOut, 'signing-key.json'),
      certSigPath: path.join(indexOut, 'signing-key.json.sig'),
      rootKeysPath,
      now,
    });
    assert.equal(signed.ok, true);

    const chain = verifyChain({
      indexBytes: fs.readFileSync(indexPath),
      indexSig: fs.readFileSync(`${indexPath}.sig`, 'utf8').trim(),
      certBytes: fs.readFileSync(path.join(indexOut, 'signing-key.json')),
      certSig: fs.readFileSync(path.join(indexOut, 'signing-key.json.sig'), 'utf8').trim(),
      rootKeys: JSON.parse(fs.readFileSync(rootKeysPath, 'utf8')),
      now,
    });
    assert.equal(chain.ok, true);

    const verified = verifyIndex({ dir: indexOut, rootKeysPath, now });
    assert.equal(verified.ok, true);
  } finally {
    rmTree(root);
  }
});

test('index sign refuses a signing key that does not match the certificate', () => {
  const root = tempDir();
  const now = new Date('2027-01-10T12:00:00.000Z');
  try {
    const rootOut = path.join(root, 'root');
    const signingOut = path.join(root, 'signing');
    const otherOut = path.join(root, 'other');
    const certOut = path.join(root, 'cert');
    const indexOut = path.join(root, 'index');
    fs.mkdirSync(indexOut, { recursive: true });

    const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
    const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-2027-01' });
    generateKeyFiles({ out: otherOut, id: 'other' });
    certifySigningKey({
      rootKeyPem: fs.readFileSync(path.join(rootOut, 'root-a.private.pem'), 'utf8'),
      rootId: 'root-a',
      signingPublic: signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 90,
      out: certOut,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    const { bytes } = buildIndex({
      entries: [pluginEntry()],
      previous: null,
      now,
      signingKeyId: 'ci-2027-01',
    });
    const indexPath = path.join(indexOut, 'index.json');
    fs.writeFileSync(indexPath, bytes);
    fs.copyFileSync(path.join(certOut, 'signing-key.json'), path.join(indexOut, 'signing-key.json'));
    fs.copyFileSync(path.join(certOut, 'signing-key.json.sig'), path.join(indexOut, 'signing-key.json.sig'));
    const rootKeysPath = path.join(root, 'root-keys.json');
    writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));

    const signed = signIndex({
      indexPath,
      signingKeyPem: fs.readFileSync(path.join(otherOut, 'other.private.pem'), 'utf8'),
      certPath: path.join(indexOut, 'signing-key.json'),
      certSigPath: path.join(indexOut, 'signing-key.json.sig'),
      rootKeysPath,
      now,
    });
    assert.equal(signed.ok, false);
    assert.equal(signed.reason, 'bad_index_signature');
  } finally {
    rmTree(root);
  }
});

test('index verify reports bad_index_signature after a one-byte tamper', () => {
  const root = tempDir();
  const now = new Date('2027-01-10T12:00:00.000Z');
  try {
    const rootOut = path.join(root, 'root');
    const signingOut = path.join(root, 'signing');
    const certOut = path.join(root, 'cert');
    const indexOut = path.join(root, 'index');
    fs.mkdirSync(indexOut, { recursive: true });
    const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
    const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-2027-01' });
    certifySigningKey({
      rootKeyPem: fs.readFileSync(path.join(rootOut, 'root-a.private.pem'), 'utf8'),
      rootId: 'root-a',
      signingPublic: signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 90,
      out: certOut,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    const { bytes } = buildIndex({
      entries: [pluginEntry()],
      previous: null,
      now,
      signingKeyId: 'ci-2027-01',
    });
    const indexPath = path.join(indexOut, 'index.json');
    fs.writeFileSync(indexPath, bytes);
    fs.copyFileSync(path.join(certOut, 'signing-key.json'), path.join(indexOut, 'signing-key.json'));
    fs.copyFileSync(path.join(certOut, 'signing-key.json.sig'), path.join(indexOut, 'signing-key.json.sig'));
    const rootKeysPath = path.join(root, 'root-keys.json');
    writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));
    assert.equal(
      signIndex({
        indexPath,
        signingKeyPem: fs.readFileSync(path.join(signingOut, 'ci-2027-01.private.pem'), 'utf8'),
        certPath: path.join(indexOut, 'signing-key.json'),
        certSigPath: path.join(indexOut, 'signing-key.json.sig'),
        rootKeysPath,
        now,
      }).ok,
      true,
    );
    const original = fs.readFileSync(indexPath, 'utf8');
    const flipped = original.replace('"version": 1', '"version": 2');
    assert.notEqual(flipped, original);
    fs.writeFileSync(indexPath, flipped);
    const verified = verifyIndex({ dir: indexOut, rootKeysPath, now });
    assert.equal(verified.ok, false);
    assert.equal(verified.reason, 'bad_index_signature');
  } finally {
    rmTree(root);
  }
});

test('index verify with last-version greater than index version is index_older', () => {
  const root = tempDir();
  const now = new Date('2027-01-10T12:00:00.000Z');
  try {
    const rootOut = path.join(root, 'root');
    const signingOut = path.join(root, 'signing');
    const certOut = path.join(root, 'cert');
    const indexOut = path.join(root, 'index');
    fs.mkdirSync(indexOut, { recursive: true });
    const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
    const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-2027-01' });
    certifySigningKey({
      rootKeyPem: fs.readFileSync(path.join(rootOut, 'root-a.private.pem'), 'utf8'),
      rootId: 'root-a',
      signingPublic: signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 90,
      out: certOut,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    const { bytes } = buildIndex({
      entries: [pluginEntry()],
      previous: null,
      now,
      signingKeyId: 'ci-2027-01',
    });
    const indexPath = path.join(indexOut, 'index.json');
    fs.writeFileSync(indexPath, bytes);
    fs.copyFileSync(path.join(certOut, 'signing-key.json'), path.join(indexOut, 'signing-key.json'));
    fs.copyFileSync(path.join(certOut, 'signing-key.json.sig'), path.join(indexOut, 'signing-key.json.sig'));
    const rootKeysPath = path.join(root, 'root-keys.json');
    writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));
    assert.equal(
      signIndex({
        indexPath,
        signingKeyPem: fs.readFileSync(path.join(signingOut, 'ci-2027-01.private.pem'), 'utf8'),
        certPath: path.join(indexOut, 'signing-key.json'),
        certSigPath: path.join(indexOut, 'signing-key.json.sig'),
        rootKeysPath,
        now,
      }).ok,
      true,
    );
    const verified = verifyIndex({ dir: indexOut, rootKeysPath, now, lastVersion: 99 });
    assert.equal(verified.ok, false);
    assert.equal(verified.reason, 'index_older');
  } finally {
    rmTree(root);
  }
});

test('index sign with an expired certificate reports cert_expired', () => {
  const root = tempDir();
  try {
    const rootOut = path.join(root, 'root');
    const signingOut = path.join(root, 'signing');
    const certOut = path.join(root, 'cert');
    const indexOut = path.join(root, 'index');
    fs.mkdirSync(indexOut, { recursive: true });
    const rootPair = generateKeyFiles({ out: rootOut, id: 'root-a' });
    const signingPair = generateKeyFiles({ out: signingOut, id: 'ci-2027-01' });
    certifySigningKey({
      rootKeyPem: fs.readFileSync(path.join(rootOut, 'root-a.private.pem'), 'utf8'),
      rootId: 'root-a',
      signingPublic: signingPair.publicKey,
      keyId: 'ci-2027-01',
      days: 1,
      out: certOut,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    const issued = new Date('2027-01-01T12:00:00.000Z');
    const { bytes } = buildIndex({
      entries: [pluginEntry()],
      previous: null,
      now: issued,
      signingKeyId: 'ci-2027-01',
    });
    const indexPath = path.join(indexOut, 'index.json');
    fs.writeFileSync(indexPath, bytes);
    fs.copyFileSync(path.join(certOut, 'signing-key.json'), path.join(indexOut, 'signing-key.json'));
    fs.copyFileSync(path.join(certOut, 'signing-key.json.sig'), path.join(indexOut, 'signing-key.json.sig'));
    const rootKeysPath = path.join(root, 'root-keys.json');
    writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));
    const signed = signIndex({
      indexPath,
      signingKeyPem: fs.readFileSync(path.join(signingOut, 'ci-2027-01.private.pem'), 'utf8'),
      certPath: path.join(indexOut, 'signing-key.json'),
      certSigPath: path.join(indexOut, 'signing-key.json.sig'),
      rootKeysPath,
      now: new Date('2027-01-05T00:00:00.000Z'),
    });
    assert.equal(signed.ok, false);
    assert.equal(signed.reason, 'cert_expired');
  } finally {
    rmTree(root);
  }
});
