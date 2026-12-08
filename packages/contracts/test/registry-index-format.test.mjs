import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  canonicalIndexBytes,
  checkFilePath,
  FILE_RULES,
  LIMITS,
  parseCertificate,
  parseIndex,
} from '../src/registry/index-format.mjs';

const HEX64 = 'a'.repeat(64);
const HEX40 = 'b'.repeat(40);
const PUB = Buffer.alloc(32, 7).toString('base64');
const SIG = Buffer.alloc(64, 8).toString('base64');

function plugin(overrides = {}) {
  return {
    name: 'payment-x',
    version: '1.2.0',
    summary: 'one line, ninety characters at most for the summary field here ok',
    license: 'MIT',
    type: 'payment',
    sdk: '^0.4.0',
    capabilities: ['network:fetch'],
    network_domains: ['api.example-psp.test'],
    payment_origins: {
      script: ['https://js.example-psp.test'],
      frame: [],
      connect: [],
    },
    dependencies: [{ plugin: 'orders', range: '^0.3.0' }],
    reviewed: true,
    review: { at: '2027-01-02', commit: HEX40 },
    source: {
      repository: 'https://github.com/acme/payment-x',
      tag: 'v1.2.0',
      commit: HEX40,
    },
    published_at: '2027-01-03T00:00:00.000Z',
    bundle: { sha256: HEX64, bytes: 48211 },
    manifest: { sha256: HEX64, bytes: 1893 },
    files: [{ path: 'plugin.json', sha256: HEX64, bytes: 1893 }],
    author: { key_id: 'acme-2027', public_key: PUB, signature: SIG },
    ...overrides,
  };
}

function goodIndex(overrides = {}) {
  return {
    format: 1,
    version: 12,
    issued_at: '2027-01-04T00:00:00.000Z',
    expires_at: '2027-01-18T00:00:00.000Z',
    signing_key_id: 'ci-2027-01',
    plugins: [plugin()],
    revoked: [
      {
        name: 'payment-x',
        version: '1.1.0',
        critical: true,
        reason: 'key leak in the bundle',
        revoked_at: '2027-01-03T00:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

function goodCert(overrides = {}) {
  return {
    format: 1,
    key_id: 'ci-2027-01',
    public_key: PUB,
    root_key_id: 'root-a',
    not_before: '2027-01-01T00:00:00.000Z',
    expires_at: '2027-04-01T00:00:00.000Z',
    ...overrides,
  };
}

test('LIMITS and FILE_RULES are frozen shared caps', () => {
  assert.equal(LIMITS.indexBytes, 5 * 1024 * 1024);
  assert.equal(LIMITS.maxFiles, 64);
  assert.equal(FILE_RULES.maxFiles, 64);
  assert.ok(Object.isFrozen(LIMITS));
  assert.ok(Object.isFrozen(FILE_RULES));
});

test('parseIndex accepts a good index', () => {
  const bytes = Buffer.from(`${JSON.stringify(goodIndex())}\n`, 'utf8');
  const result = parseIndex(bytes);
  assert.equal(result.ok, true);
  assert.equal(result.index.plugins[0].name, 'payment-x');
  assert.equal(result.index.plugins[0].reviewed, true);
});

test('parseIndex refuses an address field on a plugin entry', () => {
  const index = goodIndex();
  index.plugins[0] = { ...index.plugins[0], url: 'https://evil.test/bundle.tgz' };
  const result = parseIndex(Buffer.from(JSON.stringify(index), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('url') || error.includes('unknown field')));
});

test('parseIndex refuses a download field on a plugin entry', () => {
  const index = goodIndex();
  index.plugins[0] = { ...index.plugins[0], download: 'https://evil.test/x' };
  const result = parseIndex(Buffer.from(JSON.stringify(index), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('download') || error.includes('unknown field')));
});

test('parseIndex refuses bad JSON', () => {
  const result = parseIndex(Buffer.from('{', 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors[0].includes('JSON'));
});

test('parseIndex refuses a wrong format', () => {
  const result = parseIndex(Buffer.from(JSON.stringify(goodIndex({ format: 2 })), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.length >= 1);
});

test('parseIndex refuses a missing required field', () => {
  const index = goodIndex();
  delete index.signing_key_id;
  const result = parseIndex(Buffer.from(JSON.stringify(index), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('signing_key_id')));
});

test('parseIndex refuses an oversized summary', () => {
  const index = goodIndex();
  index.plugins[0] = plugin({ summary: 'x'.repeat(91) });
  const result = parseIndex(Buffer.from(JSON.stringify(index), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('summary') || error.includes('longer')));
});

test('parseIndex refuses a duplicate name and version pair', () => {
  const index = goodIndex({ plugins: [plugin(), plugin()] });
  const result = parseIndex(Buffer.from(JSON.stringify(index), 'utf8'));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('duplicate')));
});

test('canonicalIndexBytes sorts keys and ends with a newline', () => {
  const a = { format: 1, version: 1, zebra: 1, apple: 2 };
  const b = { apple: 2, zebra: 1, version: 1, format: 1 };
  const left = canonicalIndexBytes(a);
  const right = canonicalIndexBytes(b);
  assert.equal(Buffer.compare(left, right), 0);
  assert.equal(left[left.length - 1], 0x0a);
  assert.ok(left.includes(Buffer.from('"apple"', 'utf8')));
});

test('parseIndex of canonical bytes round trips', () => {
  const index = goodIndex();
  const bytes = canonicalIndexBytes(index);
  const result = parseIndex(bytes);
  assert.equal(result.ok, true);
  assert.deepEqual(result.index, JSON.parse(bytes.toString('utf8')));
});

test('checkFilePath accepts allowed paths and refuses unsafe ones', () => {
  for (const path of [
    'plugin.json',
    'registry-entry.json',
    'index.mjs',
    'admin/modules/hello.mjs',
    'locales/en.json',
  ]) {
    assert.equal(checkFilePath(path), true, path);
  }
  for (const path of [
    '../x',
    '/etc/x',
    'a//b',
    'a\\b.json',
    '.hidden/x.mjs',
    'node_modules/x.mjs',
    'package.json',
    'package-lock.json',
    'bin/tool.exe',
    'a/b/c/d/e/f.mjs',
    `${'n'.repeat(101)}.mjs`,
  ]) {
    assert.equal(checkFilePath(path), false, path);
  }
});

test('parseCertificate accepts a good certificate', () => {
  const result = parseCertificate(Buffer.from(JSON.stringify(goodCert()), 'utf8'));
  assert.equal(result.ok, true);
  assert.equal(result.cert.key_id, 'ci-2027-01');
});

test('parseCertificate refuses a lifetime above 100 days', () => {
  const result = parseCertificate(
    Buffer.from(
      JSON.stringify(
        goodCert({
          not_before: '2027-01-01T00:00:00.000Z',
          expires_at: '2027-05-01T00:00:00.000Z',
        }),
      ),
      'utf8',
    ),
  );
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('100')));
});

test('parseCertificate refuses not_before after expires_at', () => {
  const result = parseCertificate(
    Buffer.from(
      JSON.stringify(
        goodCert({
          not_before: '2027-04-01T00:00:00.000Z',
          expires_at: '2027-01-01T00:00:00.000Z',
        }),
      ),
      'utf8',
    ),
  );
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('not_before') || error.includes('before')));
});

test('author public key length matches Ed25519 raw encoding', () => {
  assert.equal(Buffer.from(PUB, 'base64').length, 32);
  assert.equal(Buffer.from(SIG, 'base64').length, 64);
  assert.equal(crypto.createHash('sha256').update(HEX64).digest('hex').length, 64);
});
