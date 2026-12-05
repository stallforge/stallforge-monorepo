// The master keyring. The active key encrypts; previous keys only decrypt. There is no default or fallback key.
// A key is generated into the data folder only on a first install (an empty data folder), never overwritten.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

// Key material lives in private fields: it never shows up in JSON, logs or inspection output.
export class Keyring {
  #keys = new Map();
  #active;
  constructor(active, previous = [], { source = 'none', generated = false, keyFile = null } = {}) {
    for (const entry of [...(active ? [active] : []), ...previous]) {
      if (this.#keys.has(entry.id))
        throw new VaultError('vault_key_invalid', `master key id "${entry.id}" appears twice`);
      this.#keys.set(entry.id, entry.key);
    }
    this.#active = active ? active.id : null;
    this.source = source;
    this.generated = generated;
    this.keyFile = keyFile;
    Object.freeze(this);
  }

  get activeId() {
    return this.#active;
  }

  get size() {
    return this.#keys.size;
  }

  has(id) {
    return this.#keys.has(id);
  }

  key(id) {
    const key = this.#keys.get(id);
    if (!key) throw new VaultError('vault_key_missing', `master key "${id}" is not configured`);
    return key;
  }

  ids() {
    return [...this.#keys.keys()];
  }

  // Key buffers of every key, for the signing-key reuse check only.
  keyBuffers() {
    return [...this.#keys.values()];
  }

  describe() {
    return { source: this.source, generated: this.generated, activeId: this.#active, keyIds: this.ids() };
  }

  toJSON() {
    return this.describe();
  }
}

export function parseKeyEntry(text, label) {
  const raw = String(text ?? '').trim();
  const at = raw.indexOf(':');
  if (at < 1) throw new VaultError('vault_key_invalid', `${label} must look like <key id>:<32 bytes in base64>`);
  const id = raw.slice(0, at).trim();
  const encoded = raw.slice(at + 1).trim();
  if (!KEY_ID.test(id)) {
    throw new VaultError(
      'vault_key_invalid',
      `${label}: the key id must be 1 to 32 lower-case letters, digits, hyphens or underscores`,
    );
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new VaultError('vault_key_invalid', `${label}: the key must be exactly 32 bytes in standard base64`);
  }
  return { id, key };
}

export function parseKeyList(text, label) {
  return String(text ?? '')
    .split(/[\r\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => parseKeyEntry(part, `${label} entry ${index + 1}`));
}

// Read this BEFORE the system store is opened: opening the store creates a file in the data folder.
export function isFirstInstall(dataDir) {
  return !fs.existsSync(dataDir) || fs.readdirSync(dataDir).length === 0;
}

function readKeyFile(file, platform) {
  if (platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) {
    throw new VaultError(
      'vault_key_file_mode',
      `the master key file ${file} can be read by other users; run chmod 600 on it`,
    );
  }
  return parseKeyEntry(fs.readFileSync(file, 'utf8'), 'master key file');
}

export function resolveKeyring({
  masterKey = null,
  masterKeyPrevious = null,
  dataDir,
  firstInstall,
  generate = () => crypto.randomBytes(32),
  now = () => new Date(),
  platform = process.platform,
} = {}) {
  const previous = masterKeyPrevious ? parseKeyList(masterKeyPrevious, 'previous master keys') : [];
  const keyFile = path.join(dataDir, 'master.key');
  if (masterKey)
    return new Keyring(parseKeyEntry(masterKey, 'master key setting'), previous, { source: 'env', keyFile });
  if (fs.existsSync(keyFile)) return new Keyring(readKeyFile(keyFile, platform), previous, { source: 'file', keyFile });
  if (firstInstall) {
    const id = `k${now().toISOString().slice(0, 10).replaceAll('-', '')}`;
    const key = generate();
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(keyFile, `${id}:${key.toString('base64')}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return new Keyring(readKeyFile(keyFile, platform), previous, { source: 'file', keyFile });
    }
    return new Keyring({ id, key }, previous, { source: 'file', generated: true, keyFile });
  }
  return new Keyring(null, previous, { source: 'none', keyFile });
}
