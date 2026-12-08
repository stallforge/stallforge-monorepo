// Settings per scope with a version. Every change writes an audit entry in the same transaction; the entry names the
// setting and its version, never the value. Secret settings go through the vault.
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';

export class SettingsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
  }
}

const OWNER = /^[a-z][a-z0-9:-]{0,80}$/;
const KEY = /^[a-z][a-z0-9_.-]{0,80}$/;
const MAX_VALUE_BYTES = 65536;

export function scopeKey(scope = {}) {
  const tenant = scope?.tenantId ?? null;
  const store = scope?.storeId ?? null;
  if (store !== null && tenant === null) throw new SettingsError('settings_invalid', 'a store scope needs a tenant id');
  if (tenant === null) return 'platform';
  return store === null ? `tenant:${tenant}` : `tenant:${tenant}/store:${store}`;
}

function check(owner, key) {
  if (!OWNER.test(owner ?? ''))
    throw new SettingsError('settings_invalid', 'the setting owner must be a plugin name or "core"');
  if (!KEY.test(key ?? ''))
    throw new SettingsError(
      'settings_invalid',
      'the setting key must be lower case letters, digits, dots, hyphens or underscores',
    );
}

function encodeValue(value) {
  const json = JSON.stringify(value);
  if (json === undefined) throw new SettingsError('settings_invalid', 'a setting value must be JSON data');
  if (Buffer.byteLength(json) > MAX_VALUE_BYTES)
    throw new SettingsError('settings_invalid', 'a setting value is limited to 65536 bytes');
  return json;
}

export function createSettings({ audit, vault, newId = defaultNewId, now = nowIso }) {
  return {
    // reader is the store or a transaction handle. Returns undefined when the setting is not set.
    async get(reader, { owner, key, scope }) {
      check(owner, key);
      const row = await reader.get(
        'SELECT value_json FROM settings WHERE scope_key = ? AND owner = ? AND setting_key = ?',
        [scopeKey(scope), owner, key],
      );
      return row === null ? undefined : JSON.parse(row.value_json);
    },

    async getVersioned(reader, { owner, key, scope }) {
      check(owner, key);
      const row = await reader.get(
        'SELECT value_json, version FROM settings WHERE scope_key = ? AND owner = ? AND setting_key = ?',
        [scopeKey(scope), owner, key],
      );
      return row === null ? undefined : { value: JSON.parse(row.value_json), version: Number(row.version) };
    },

    async set(tx, { owner, key, value, scope, actor, requestId }) {
      check(owner, key);
      const json = encodeValue(value);
      const scoped = scopeKey(scope);
      const existing = await tx.get(
        'SELECT id, version FROM settings WHERE scope_key = ? AND owner = ? AND setting_key = ?',
        [scoped, owner, key],
      );
      const at = now();
      let version = 1;
      if (existing === null) {
        await tx.run(
          'INSERT INTO settings (id, scope_key, tenant_id, store_id, owner, setting_key, value_json, version, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            newId(),
            scoped,
            scope?.tenantId ?? null,
            scope?.storeId ?? null,
            owner,
            key,
            json,
            1,
            at,
            actor?.id ?? null,
          ],
        );
      } else {
        version = Number(existing.version) + 1;
        await tx.run('UPDATE settings SET value_json = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = ?', [
          json,
          version,
          at,
          actor?.id ?? null,
          existing.id,
        ]);
      }
      await audit.record(tx, {
        actor,
        action: 'setting.change',
        target: `${owner}/${key}`,
        scope,
        requestId,
        details: { owner, name: key, version },
      });
      return { version };
    },

    async setSecret(tx, { owner, key, plaintext, scope, actor, requestId }) {
      const saved = await vault.put(tx, { owner, name: key, plaintext });
      await audit.record(tx, {
        actor,
        action: 'secret.change',
        target: `${owner}/${key}`,
        scope,
        requestId,
        details: { owner, name: key, key_id: saved.keyId },
      });
      return { keyId: saved.keyId };
    },

    /** Deletes every settings row owned by a plugin. Returns how many rows were removed. */
    async removeByOwner(tx, owner) {
      if (typeof owner !== 'string' || owner.length === 0) throw new SettingsError('bad_input', 'owner is required');
      const result = await tx.run('DELETE FROM settings WHERE owner = ?', [owner]);
      return Number(result.changes ?? 0);
    },
  };
}
