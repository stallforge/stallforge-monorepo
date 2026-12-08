// Stored secrets: AES-256-GCM, 12-byte random nonce, associated data "<secret id>|<key id>", stored as
// v1.<key id>.<nonce>.<ciphertext and tag> (base64url). Plaintext never leaves this module except through get().
import crypto from 'node:crypto';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { VaultError } from './keyring.mjs';

const OWNER = /^[a-z][a-z0-9:-]{0,80}$/;
const NAME = /^[a-z][a-z0-9_.-]{0,80}$/;
const MAX_PLAINTEXT_BYTES = 8192;
const aad = (secretId, keyId) => Buffer.from(`${secretId}|${keyId}`, 'utf8');

export function encryptSecret({ key, keyId, secretId, plaintext, nonce = crypto.randomBytes(12) }) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad(secretId, keyId));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `v1.${keyId}.${nonce.toString('base64url')}.${body.toString('base64url')}`;
}

export function parseSealed(text) {
  const match = /^v1\.([a-z0-9][a-z0-9_-]{0,31})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/.exec(String(text));
  if (!match) throw new VaultError('vault_format', 'the stored secret is not in the expected format');
  return { keyId: match[1], nonce: Buffer.from(match[2], 'base64url'), body: Buffer.from(match[3], 'base64url') };
}

export function decryptSecret({ keyring, secretId, sealed }) {
  const { keyId, nonce, body } = parseSealed(sealed);
  if (!keyring.has(keyId))
    throw new VaultError(
      'vault_key_missing',
      `secret ${secretId} needs master key "${keyId}", which is not configured`,
    );
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyring.key(keyId), nonce, { authTagLength: 16 });
  decipher.setAAD(aad(secretId, keyId));
  decipher.setAuthTag(body.subarray(body.length - 16));
  try {
    return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString('utf8');
  } catch {
    throw new VaultError(
      'vault_decrypt_failed',
      `secret ${secretId} could not be decrypted (wrong key or altered data)`,
    );
  }
}

// reader is the store or a transaction handle; writes need a transaction handle.
export function createVault({ keyring, newId = defaultNewId, now = nowIso }) {
  const check = (owner, name) => {
    if (!OWNER.test(owner ?? ''))
      throw new VaultError('vault_invalid', 'the secret owner must be a plugin name or "core"');
    if (!NAME.test(name ?? ''))
      throw new VaultError(
        'vault_invalid',
        'the secret name must be lower case letters, digits, dots, hyphens or underscores',
      );
  };
  const vault = {
    async put(tx, { owner, name, plaintext }) {
      check(owner, name);
      if (typeof plaintext !== 'string' || plaintext === '' || Buffer.byteLength(plaintext) > MAX_PLAINTEXT_BYTES) {
        throw new VaultError('vault_invalid', 'a secret must be 1 to 8192 bytes of text');
      }
      if (keyring.activeId === null) {
        throw new VaultError(
          'vault_key_missing',
          'no master key is configured; set the master key setting, or start on an empty data folder so one is generated',
        );
      }
      const existing = await tx.get('SELECT id FROM secrets WHERE owner = ? AND name = ?', [owner, name]);
      const id = existing?.id ?? newId();
      const keyId = keyring.activeId;
      const ciphertext = encryptSecret({ key: keyring.key(keyId), keyId, secretId: id, plaintext });
      const at = now();
      if (existing === null) {
        await tx.run(
          'INSERT INTO secrets (id, owner, name, key_id, ciphertext, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [id, owner, name, keyId, ciphertext, at, at],
        );
      } else {
        await tx.run('UPDATE secrets SET key_id = ?, ciphertext = ?, updated_at = ? WHERE id = ?', [
          keyId,
          ciphertext,
          at,
          id,
        ]);
      }
      return { id, keyId };
    },

    async get(reader, { owner, name }) {
      check(owner, name);
      const row = await reader.get('SELECT id, ciphertext FROM secrets WHERE owner = ? AND name = ?', [owner, name]);
      return row === null ? null : decryptSecret({ keyring, secretId: row.id, sealed: row.ciphertext });
    },

    async remove(tx, { owner, name }) {
      check(owner, name);
      return (await tx.run('DELETE FROM secrets WHERE owner = ? AND name = ?', [owner, name])).changes > 0;
    },

    /** Deletes every secret owned by a plugin. Returns how many rows were removed. Never returns values. */
    async removeByOwner(tx, owner) {
      if (typeof owner !== 'string' || owner.length === 0) {
        throw new VaultError('bad_input', 'owner is required');
      }
      return Number((await tx.run('DELETE FROM secrets WHERE owner = ?', [owner])).changes ?? 0);
    },

    // Metadata only, never plaintext or ciphertext.
    async list(reader, { owner } = {}) {
      const rows = owner
        ? await reader.all('SELECT id, owner, name, key_id, updated_at FROM secrets WHERE owner = ? ORDER BY name', [
            owner,
          ])
        : await reader.all('SELECT id, owner, name, key_id, updated_at FROM secrets ORDER BY owner, name');
      return rows.map((row) => ({
        id: row.id,
        owner: row.owner,
        name: row.name,
        keyId: row.key_id,
        updatedAt: row.updated_at,
      }));
    },

    async status(reader) {
      const rows = await reader.all('SELECT key_id, COUNT(*) AS n FROM secrets GROUP BY key_id');
      const byKeyId = Object.fromEntries(rows.map((row) => [row.key_id, Number(row.n)]));
      return {
        total: Object.values(byKeyId).reduce((sum, n) => sum + n, 0),
        byKeyId,
        missingKeyIds: Object.keys(byKeyId).filter((id) => !keyring.has(id)),
      };
    },

    // Boot check: stored secrets exist, so every key they need must be configured.
    async assertReadable(reader) {
      const { total, missingKeyIds } = await vault.status(reader);
      if (total > 0 && keyring.size === 0) {
        throw new VaultError(
          'vault_key_missing',
          'encrypted secrets exist but no master key is configured; set the master key setting or restore the key file',
        );
      }
      if (missingKeyIds.length > 0) {
        throw new VaultError(
          'vault_key_missing',
          `stored secrets need master key id ${missingKeyIds.join(', ')}, which is not configured; add them as previous master keys`,
        );
      }
    },
  };
  return vault;
}
