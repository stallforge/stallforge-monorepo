// In-memory signed registry fixtures for tests. Keys stay in memory; nothing is written to disk.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { authorMessage } from '#contracts/src/registry/keys.mjs';
import { SDK_VERSION } from '#sdk';
import { RegistryFetchError } from '../../src/registry/guarded-fetch.mjs';

const HEX64 = 'a'.repeat(64);
const HEX40 = 'b'.repeat(40);
const SIG = Buffer.alloc(64, 8).toString('base64');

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

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function walkFiles(root) {
  /** @type {Array<{ path: string, bytes: Buffer }>} */
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else out.push({ path: rel, bytes: fs.readFileSync(full) });
    }
  };
  walk(root, '');
  return out;
}

export function pluginEntry(overrides = {}) {
  return {
    name: 'payment-x',
    version: '1.2.0',
    summary: 'one line, ninety characters at most for the summary field here ok',
    license: 'MIT',
    type: 'payment',
    sdk: `^${SDK_VERSION}`,
    capabilities: ['network:fetch'],
    network_domains: ['api.example-psp.test'],
    payment_origins: {
      script: ['https://js.example-psp.test'],
      frame: [],
      connect: [],
    },
    dependencies: [],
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
    author: { key_id: 'acme-2027', public_key: Buffer.alloc(32, 7).toString('base64'), signature: SIG },
    ...overrides,
  };
}

/**
 * Builds an index entry and blob map from a real plugin folder (writePlugin output).
 * @param {string} dir
 * @param {object} [overrides]
 * @param {{ privateKey: any, publicBase64: string, keyId?: string } | null} [authorKey]
 */
export function entryFromPluginDir(dir, overrides = {}, authorKey = null) {
  const files = walkFiles(dir);
  const listed = files.map((file) => ({
    path: file.path,
    sha256: sha256Hex(file.bytes),
    bytes: file.bytes.length,
  }));
  const manifestFile = files.find((file) => file.path === 'plugin.json');
  if (!manifestFile) throw new Error('plugin folder needs plugin.json');
  const manifest = JSON.parse(manifestFile.bytes.toString('utf8'));
  const regFile = files.find((file) => file.path === 'registry-entry.json');
  const reg = regFile ? JSON.parse(regFile.bytes.toString('utf8')) : null;
  const bundleSha = reg?.bundle?.sha256 ?? listed.find((file) => file.path.endsWith('.mjs'))?.sha256;
  const bundleBytes = reg?.bundle?.bytes ?? listed.find((file) => file.path.endsWith('.mjs'))?.bytes;
  /** @type {any} */
  const entry = pluginEntry({
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    type: manifest.type,
    sdk: manifest.sdk,
    capabilities: [...(manifest.capabilities ?? [])],
    network_domains: [...(manifest.network?.domains ?? [])],
    payment_origins: manifest.payment_origins ?? { script: [], frame: [], connect: [] },
    dependencies: (manifest.dependencies ?? []).map((dep) => ({
      plugin: dep.plugin ?? dep.name,
      range: dep.range ?? dep.version,
    })),
    bundle: { sha256: bundleSha, bytes: bundleBytes },
    manifest: { sha256: sha256Hex(manifestFile.bytes), bytes: manifestFile.bytes.length },
    files: listed,
    author: undefined,
    ...overrides,
  });
  const key = authorKey === null ? pair() : authorKey;
  if (authorKey !== false) {
    entry.author = {
      key_id: key.keyId ?? 'author-test',
      public_key: key.publicBase64,
      signature: sign(authorMessage(entry.name, entry.version, entry.bundle.sha256), key.privateKey),
    };
  }
  return {
    entry,
    blobs: new Map(files.map((file) => [sha256Hex(file.bytes), file.bytes])),
    authorKey: key,
  };
}

/**
 * @param {{
 *   plugins?: any[],
 *   version?: number,
 *   now?: Date,
 *   baseUrl?: string,
 *   rootKeyId?: string,
 *   issued_at?: string,
 *   expires_at?: string,
 *   cert_expires_at?: string,
 *   not_before?: string,
 *   revoked?: any[],
 *   blobs?: Map<string, Buffer>,
 * }} [options]
 */
export function makeRegistryFixture(options = {}) {
  const root = pair();
  const signing = pair();
  const now = options.now ?? new Date('2027-01-10T12:00:00.000Z');
  const rootKeyId = options.rootKeyId ?? 'root-a';
  const version = options.version ?? 12;
  const baseUrl = options.baseUrl ?? 'https://registry.example.test/';
  const plugins = options.plugins ?? [
    pluginEntry({ name: 'alpha-plugin', version: '1.0.0' }),
    pluginEntry({ name: 'beta-plugin', version: '2.0.0', type: 'shipping' }),
  ];
  const cert = {
    format: 1,
    key_id: 'ci-2027-01',
    public_key: signing.publicBase64,
    root_key_id: rootKeyId,
    not_before: options.not_before ?? '2027-01-01T00:00:00.000Z',
    expires_at: options.cert_expires_at ?? '2027-04-01T00:00:00.000Z',
  };
  const index = {
    format: 1,
    version,
    issued_at: options.issued_at ?? '2027-01-04T00:00:00.000Z',
    expires_at: options.expires_at ?? '2027-01-18T00:00:00.000Z',
    signing_key_id: 'ci-2027-01',
    plugins,
    revoked: options.revoked ?? [],
  };
  const certBytes = Buffer.from(`${JSON.stringify(cert)}\n`, 'utf8');
  const indexBytes = Buffer.from(`${JSON.stringify(index)}\n`, 'utf8');
  const files = new Map([
    [`${baseUrl}index.json`, indexBytes],
    [`${baseUrl}index.json.sig`, Buffer.from(sign(indexBytes, signing.privateKey), 'utf8')],
    [`${baseUrl}signing-key.json`, certBytes],
    [`${baseUrl}signing-key.json.sig`, Buffer.from(sign(certBytes, root.privateKey), 'utf8')],
  ]);
  const blobs = options.blobs ?? new Map();
  for (const [hash, bytes] of blobs) {
    files.set(`${baseUrl}blobs/${hash}`, bytes);
  }

  let blobHits = 0;
  async function fetchBytes({ url }) {
    const bytes = files.get(url);
    if (!bytes) throw new RegistryFetchError('failed', `unknown url ${url}`);
    if (String(url).includes('/blobs/')) blobHits += 1;
    return { status: 200, bytes, headers: {} };
  }

  const rootKeys = [
    {
      id: rootKeyId,
      public_key: root.publicBase64,
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_until: null,
    },
  ];

  return {
    root,
    signing,
    now,
    index,
    cert,
    indexBytes,
    certBytes,
    rootKeys,
    files,
    blobs,
    fetchBytes,
    baseUrl,
    pair,
    sign,
    blobHits: () => blobHits,
    resetBlobHits() {
      blobHits = 0;
    },
    setFile(filePath, bytes) {
      files.set(`${baseUrl}${filePath}`, bytes);
    },
    setBlob(hash, bytes) {
      blobs.set(hash, bytes);
      files.set(`${baseUrl}blobs/${hash}`, bytes);
    },
    resignIndex(nextIndex) {
      const nextBytes = Buffer.from(`${JSON.stringify(nextIndex)}\n`, 'utf8');
      files.set(`${baseUrl}index.json`, nextBytes);
      files.set(`${baseUrl}index.json.sig`, Buffer.from(sign(nextBytes, signing.privateKey), 'utf8'));
      index.plugins = nextIndex.plugins;
      index.revoked = nextIndex.revoked ?? index.revoked;
      index.version = nextIndex.version ?? index.version;
      return nextBytes;
    },
  };
}

export { pair, sha256Hex, sign };
