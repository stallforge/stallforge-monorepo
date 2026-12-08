import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { verifyChain } from '#contracts/src/registry/chain.mjs';
import { parseIndex } from '#contracts/src/registry/index-format.mjs';
import { authorMessage } from '#contracts/src/registry/keys.mjs';
import { certifySigningKey } from '../src/certify.mjs';
import { prepareFromPointerFile } from '../src/entries/prepare.mjs';
import { generateKeyFiles } from '../src/keys.mjs';
import { run } from '../src/main.mjs';
import { publicRawBase64FromPrivatePem, signDetached } from '../src/sign-bytes.mjs';
import { buildSite } from '../src/site/build.mjs';
import { signSite } from '../src/site/sign.mjs';
import { rmTree, rootKeysDocument, tempDir, writeJson } from './helpers.mjs';
import { createPluginRepo, pointerFor } from './plugin-fixture.mjs';

const NOW = new Date('2027-01-10T12:00:00.000Z');

function attachAuthor(entry, authorPem, keyId = 'author-one') {
  const signature = signDetached(authorMessage(entry.name, entry.version, entry.bundle.sha256), authorPem);
  return {
    ...entry,
    author: {
      key_id: keyId,
      public_key: publicRawBase64FromPrivatePem(authorPem),
      signature,
    },
  };
}

async function prepareFixtureSite(root) {
  const fixture = await createPluginRepo();
  const pointerFile = path.join(root, 'entries', 'gate-demo.json');
  writeJson(pointerFile, pointerFor(fixture));
  const work = path.join(root, 'work');
  const built = path.join(root, 'built');
  fs.mkdirSync(work, { recursive: true });
  const prepared = await prepareFromPointerFile({
    pointerFile,
    version: '0.1.0',
    workDir: work,
    outDir: built,
    runners: fixture.runners,
    now: new Date('2027-01-03T00:00:00.000Z'),
  });
  assert.equal(prepared.ok, true, (prepared.problems ?? []).join('\n'));
  assert.ok(prepared.prepared?.entry);
  const authorOut = path.join(root, 'author-keys');
  generateKeyFiles({ out: authorOut, id: 'author-one' });
  const authorPem = fs.readFileSync(path.join(authorOut, 'author-one.private.pem'), 'utf8');
  const entry = attachAuthor(prepared.prepared.entry, authorPem);
  fs.writeFileSync(prepared.prepared.entryFile, `${JSON.stringify(entry, null, 2)}\n`);
  const reviewsDir = path.join(root, 'reviews');
  fs.mkdirSync(reviewsDir, { recursive: true });
  writeJson(path.join(reviewsDir, 'gate-demo.json'), {
    format: 1,
    name: 'gate-demo',
    reviews: [
      {
        version: '0.1.0',
        commit: fixture.commit,
        reviewer: 'maintainer-one',
        at: '2027-01-09T00:00:00.000Z',
      },
    ],
  });
  const reviewersFile = path.join(root, 'reviewers.json');
  writeJson(reviewersFile, { format: 1, reviewers: ['maintainer-one'] });
  return { fixture, built, reviewsDir, reviewersFile, entry };
}

function makeKeys(root, now = NOW) {
  const rootOut = path.join(root, 'root-keys');
  const signingOut = path.join(root, 'signing-keys');
  const certOut = path.join(root, 'cert');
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
  const rootKeysPath = path.join(root, 'root-keys.json');
  writeJson(rootKeysPath, rootKeysDocument('root-a', rootPair.publicKey));
  return {
    rootKeysPath,
    signingKeyPem: fs.readFileSync(path.join(signingOut, 'ci-2027-01.private.pem'), 'utf8'),
    certPath: certified.certPath,
    certSigPath: certified.sigPath,
    signingKeyId: 'ci-2027-01',
    now,
  };
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

test('site build refuses a non-empty out directory', async () => {
  const root = tempDir('site-build-nonempty-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const out = path.join(root, 'site');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'keep.txt'), 'x\n');
    assert.throws(
      () =>
        buildSite({
          builtDir: built,
          reviewsDir,
          reviewersFile,
          previous: null,
          signingKeyId: 'ci-2027-01',
          outDir: out,
          now: NOW,
        }),
      /not empty|non-empty|must be empty/i,
    );
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site build writes unsigned index and content-addressed blobs', async () => {
  const root = tempDir('site-build-blobs-');
  try {
    const { fixture, built, reviewsDir, reviewersFile, entry } = await prepareFixtureSite(root);
    const out = path.join(root, 'site');
    const result = buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: 'ci-2027-01',
      outDir: out,
      now: NOW,
    });
    assert.equal(result.ok, true, result.reason ?? '');
    assert.ok(fs.existsSync(path.join(out, 'index.json')));
    assert.equal(fs.existsSync(path.join(out, 'index.json.sig')), false);

    const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
    assert.equal(index.plugins.length, 1);
    assert.equal(index.plugins[0].name, 'gate-demo');
    assert.equal(index.plugins[0].reviewed, true);

    for (const file of entry.files) {
      const blobPath = path.join(out, 'blobs', file.sha256);
      assert.ok(fs.existsSync(blobPath), `missing blob ${file.sha256}`);
      const bytes = fs.readFileSync(blobPath);
      assert.equal(bytes.length, file.bytes);
      assert.equal(sha256Hex(bytes), file.sha256);
    }
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site build deduplicates identical blob hashes', async () => {
  const root = tempDir('site-build-dedupe-');
  try {
    const { fixture, built, reviewsDir, reviewersFile, entry } = await prepareFixtureSite(root);
    const out = path.join(root, 'site');
    buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: 'ci-2027-01',
      outDir: out,
      now: NOW,
    });
    const unique = new Set(entry.files.map((file) => file.sha256));
    const blobNames = fs.readdirSync(path.join(out, 'blobs'));
    assert.equal(blobNames.length, unique.size);
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site sign copies certs, writes sig, and verifyChain accepts the site', async () => {
  const root = tempDir('site-sign-chain-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const keys = makeKeys(root);
    const out = path.join(root, 'site');
    buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: keys.signingKeyId,
      outDir: out,
      now: keys.now,
    });
    const signed = signSite({
      siteDir: out,
      signingKeyPem: keys.signingKeyPem,
      certPath: keys.certPath,
      certSigPath: keys.certSigPath,
      rootKeysPath: keys.rootKeysPath,
      now: keys.now,
    });
    assert.equal(signed.ok, true, signed.reason ?? '');
    assert.ok(fs.existsSync(path.join(out, 'index.json.sig')));
    assert.ok(fs.existsSync(path.join(out, 'signing-key.json')));
    assert.ok(fs.existsSync(path.join(out, 'signing-key.json.sig')));

    const chain = verifyChain({
      indexBytes: fs.readFileSync(path.join(out, 'index.json')),
      indexSig: fs.readFileSync(path.join(out, 'index.json.sig'), 'utf8').trim(),
      certBytes: fs.readFileSync(path.join(out, 'signing-key.json')),
      certSig: fs.readFileSync(path.join(out, 'signing-key.json.sig'), 'utf8').trim(),
      rootKeys: JSON.parse(fs.readFileSync(keys.rootKeysPath, 'utf8')),
      now: keys.now,
    });
    assert.equal(chain.ok, true, chain.reason ?? '');
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site sign verifies every indexed file exists under blobs with matching hash and length', async () => {
  const root = tempDir('site-sign-blobs-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const keys = makeKeys(root);
    const out = path.join(root, 'site');
    buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: keys.signingKeyId,
      outDir: out,
      now: keys.now,
    });
    const signed = signSite({
      siteDir: out,
      signingKeyPem: keys.signingKeyPem,
      certPath: keys.certPath,
      certSigPath: keys.certSigPath,
      rootKeysPath: keys.rootKeysPath,
      now: keys.now,
    });
    assert.equal(signed.ok, true, signed.reason ?? '');

    const parsed = parseIndex(fs.readFileSync(path.join(out, 'index.json')));
    assert.equal(parsed.ok, true, (parsed.errors ?? []).join('\n'));
    for (const plugin of parsed.index.plugins) {
      for (const file of plugin.files) {
        const blob = fs.readFileSync(path.join(out, 'blobs', file.sha256));
        assert.equal(blob.length, file.bytes);
        assert.equal(sha256Hex(blob), file.sha256);
      }
    }
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site sign fails when an extra file sits under blobs', async () => {
  const root = tempDir('site-sign-extra-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const keys = makeKeys(root);
    const out = path.join(root, 'site');
    buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: keys.signingKeyId,
      outDir: out,
      now: keys.now,
    });
    fs.writeFileSync(path.join(out, 'blobs', 'f'.repeat(64)), 'orphan\n');
    const signed = signSite({
      siteDir: out,
      signingKeyPem: keys.signingKeyPem,
      certPath: keys.certPath,
      certSigPath: keys.certSigPath,
      rootKeysPath: keys.rootKeysPath,
      now: keys.now,
    });
    assert.equal(signed.ok, false);
    assert.match(String(signed.reason), /extra|orphan|not listed|unexpected/i);
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('site sign fails when a listed blob hash is wrong', async () => {
  const root = tempDir('site-sign-badhash-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const keys = makeKeys(root);
    const out = path.join(root, 'site');
    buildSite({
      builtDir: built,
      reviewsDir,
      reviewersFile,
      previous: null,
      signingKeyId: keys.signingKeyId,
      outDir: out,
      now: keys.now,
    });
    const blobs = fs.readdirSync(path.join(out, 'blobs'));
    assert.ok(blobs.length > 0);
    fs.writeFileSync(path.join(out, 'blobs', blobs[0]), 'tampered-bytes\n');
    const signed = signSite({
      siteDir: out,
      signingKeyPem: keys.signingKeyPem,
      certPath: keys.certPath,
      certSigPath: keys.certSigPath,
      rootKeysPath: keys.rootKeysPath,
      now: keys.now,
    });
    assert.equal(signed.ok, false);
    assert.match(String(signed.reason), /hash|sha256|mismatch|bytes/i);
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('CLI site build and site sign end to end; signer never reads process.env for the key', async () => {
  const root = tempDir('site-cli-e2e-');
  try {
    const { fixture, built, reviewsDir, reviewersFile } = await prepareFixtureSite(root);
    const keys = makeKeys(root);
    const out = path.join(root, 'site');
    const keyFile = path.join(root, 'signing.private.pem');
    fs.writeFileSync(keyFile, keys.signingKeyPem, { mode: 0o600 });

    const previousEnv = process.env.SIGNING_KEY_PEM;
    process.env.SIGNING_KEY_PEM = 'this-must-not-be-used';
    try {
      const buildCode = await run(
        [
          'site',
          'build',
          '--built',
          built,
          '--reviews',
          reviewsDir,
          '--reviewers',
          reviewersFile,
          '--signing-key-id',
          keys.signingKeyId,
          '--out',
          out,
        ],
        { capture: true, now: keys.now },
      );
      assert.equal(buildCode.code, 0, buildCode.err);

      const signCode = await run(
        [
          'site',
          'sign',
          '--site',
          out,
          '--signing-key',
          keyFile,
          '--cert',
          keys.certPath,
          '--cert-sig',
          keys.certSigPath,
          '--root-keys',
          keys.rootKeysPath,
        ],
        { capture: true, now: keys.now },
      );
      assert.equal(signCode.code, 0, signCode.err);

      const chain = verifyChain({
        indexBytes: fs.readFileSync(path.join(out, 'index.json')),
        indexSig: fs.readFileSync(path.join(out, 'index.json.sig'), 'utf8').trim(),
        certBytes: fs.readFileSync(path.join(out, 'signing-key.json')),
        certSig: fs.readFileSync(path.join(out, 'signing-key.json.sig'), 'utf8').trim(),
        rootKeys: JSON.parse(fs.readFileSync(keys.rootKeysPath, 'utf8')),
        now: keys.now,
      });
      assert.equal(chain.ok, true, chain.reason ?? '');
    } finally {
      if (previousEnv === undefined) delete process.env.SIGNING_KEY_PEM;
      else process.env.SIGNING_KEY_PEM = previousEnv;
    }
    fixture.dispose();
  } finally {
    rmTree(root);
  }
});

test('no site module reads process.env', () => {
  const siteDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src/site');
  for (const name of fs.readdirSync(siteDir)) {
    if (!name.endsWith('.mjs')) continue;
    const text = fs.readFileSync(path.join(siteDir, name), 'utf8');
    assert.equal(text.includes('process.env'), false, `${name} must not read process.env`);
  }
});
