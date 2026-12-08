import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HEX64 = 'a'.repeat(64);
const HEX40 = 'b'.repeat(40);
const PUB = Buffer.alloc(32, 7).toString('base64');
const SIG = Buffer.alloc(64, 8).toString('base64');

export function tempDir(prefix = 'registry-tools-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmTree(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function pluginEntry(overrides = {}) {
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

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function rootKeysDocument(id, publicKey, validFrom = '2026-01-01T00:00:00.000Z') {
  return [
    {
      id,
      public_key: publicKey,
      valid_from: validFrom,
      valid_until: null,
    },
  ];
}

export function randomId(prefix = 'k') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}
