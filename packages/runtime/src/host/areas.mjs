// The small host areas: data (a thin wrapper over the backend), settings, crypto, audit and i18n, plus the secret reader that
// only the host uses. A plugin can never read a secret setting; the host substitutes it into calls.
import crypto from 'node:crypto';
import { DataError } from '#contracts/src/data-api/reference-store.mjs';
import { argon2Available, hashPassword, PasswordPolicyError, verifyPassword } from '../crypto/password.mjs';
import { normalizeScope, PLATFORM_SCOPE } from '../tenancy/scope.mjs';
import { bad, HostError } from './errors.mjs';
import { checkShape } from './shape.mjs';

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,2}$/;
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest();
export const settingOf = (manifest, key) => (manifest?.settings ?? []).find((item) => item.key === key);

export function createSecrets({ vault, store, manifestOf }) {
  return {
    async value(plugin, key) {
      if (settingOf(manifestOf(plugin), key)?.type !== 'secret')
        throw new HostError('unknown_setting', `${String(key)} is not a declared secret setting`);
      const value = await vault.get(store, { owner: plugin, name: key });
      if (typeof value !== 'string' || value === '')
        throw new HostError('secret_not_set', `the secret setting ${key} has no value`);
      return value;
    },
    async all(plugin) {
      const found = [];
      for (const item of manifestOf(plugin)?.settings ?? []) {
        if (item.type !== 'secret') continue;
        const value = await vault.get(store, { owner: plugin, name: item.key });
        if (typeof value === 'string' && value !== '') found.push(value);
      }
      return found;
    },
  };
}

export function createDataArea({ backend, manifestOf, scope }) {
  const ready = new Set();
  async function ensure(plugin) {
    if (ready.has(plugin)) return;
    await backend.declare(plugin, manifestOf(plugin)?.tables ?? []);
    ready.add(plugin);
  }
  return {
    async call(plugin, method, args) {
      if (args.length !== 1) throw bad('data calls take one input object', 'bad_shape');
      await ensure(plugin);
      try {
        return await backend.execute(scope(plugin), plugin, method, args[0]);
      } catch (error) {
        if (error instanceof DataError) throw new HostError(error.code, error.message, error.details);
        throw error;
      }
    },
    detach: (plugin) => ready.delete(plugin),
  };
}

/** Host scope uses { tenant, store }; settings rows use { tenantId, storeId }. */
export function toSettingsScope(hostScope) {
  const tenant = hostScope?.tenant ?? null;
  const store = hostScope?.store ?? null;
  if (tenant === null || tenant === PLATFORM_SCOPE.tenant) return {};
  if (store === null || store === '-') return { tenantId: tenant };
  return { tenantId: tenant, storeId: store };
}

export function createSettingsArea({ settings, store, manifestOf, scope }) {
  return {
    async call(plugin, _method, args) {
      const declared = settingOf(manifestOf(plugin), args[0]);
      if (declared === undefined)
        throw new HostError('unknown_setting', `${String(args[0])} is not a declared setting`);
      if (declared.type === 'secret')
        throw new HostError('secret_not_readable', `${declared.key} is a secret setting and cannot be read`);
      const settingsScope = toSettingsScope(typeof scope === 'function' ? scope(plugin) : null);
      if (settingsScope.storeId) {
        const atStore = await settings.get(store, { owner: plugin, key: declared.key, scope: settingsScope });
        if (atStore !== undefined) return atStore;
      }
      if (settingsScope.tenantId) {
        const atTenant = await settings.get(store, {
          owner: plugin,
          key: declared.key,
          scope: { tenantId: settingsScope.tenantId },
        });
        if (atTenant !== undefined) return atTenant;
      }
      const atPlatform = await settings.get(store, { owner: plugin, key: declared.key });
      if (atPlatform !== undefined) return atPlatform;
      return declared.default ?? null;
    },
  };
}

function bytesOf(input) {
  if (input === null || typeof input !== 'object') throw bad('input must be an object', 'bad_shape');
  const text = input.data_text;
  const base64 = input.data_base64;
  if ((text === undefined) === (base64 === undefined))
    throw bad('give exactly one of data_text and data_base64', 'bad_shape');
  if (text !== undefined) {
    if (typeof text !== 'string') throw bad('data_text must be a string', 'bad_shape');
    return Buffer.from(text, 'utf8');
  }
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
    throw bad('data_base64 is not base64', 'bad_shape');
  return Buffer.from(base64, 'base64');
}

function exactKeys(input, allowed) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw bad('crypto input must be a plain object', 'bad_shape');
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw bad('unexpected field', 'bad_shape');
  }
}

export function createCryptoArea({
  secrets,
  passwords = { hash: hashPassword, verify: verifyPassword, argon2Available },
}) {
  return {
    async call(plugin, method, args) {
      if (args.length !== 1) throw bad('crypto calls take one input object', 'bad_shape');
      const [input] = args;
      if (method === 'hmac') {
        if (typeof input?.secret !== 'string') throw bad('secret must name a secret setting', 'bad_shape');
        if (input.encoding !== undefined && input.encoding !== 'hex' && input.encoding !== 'base64')
          throw bad('encoding must be hex or base64', 'bad_shape');
        const key = await secrets.value(plugin, input.secret);
        return crypto
          .createHmac('sha256', key)
          .update(bytesOf(input))
          .digest(input.encoding ?? 'hex');
      }
      if (method === 'sha256') return crypto.createHash('sha256').update(bytesOf(input)).digest('hex');
      if (method === 'random_bytes') {
        if (!Number.isInteger(input?.length) || input.length < 1 || input.length > 1024)
          throw bad('length must be 1 to 1024', 'bad_shape');
        return crypto.randomBytes(input.length).toString('base64');
      }
      if (method === 'password_hash') {
        exactKeys(input, ['password']);
        if (typeof input.password !== 'string') throw bad('password must be a string', 'bad_shape');
        if (!passwords.argon2Available())
          throw new HostError(
            'unavailable',
            'argon2id is not available on this runtime, so no password hash is written',
          );
        try {
          return { hash: await passwords.hash(input.password, { algorithm: 'argon2id' }) };
        } catch (error) {
          if (error instanceof PasswordPolicyError) throw bad(error.message, 'password_policy');
          throw error;
        }
      }
      if (method === 'password_verify') {
        exactKeys(input, ['password', 'hash']);
        if (typeof input.password !== 'string' || typeof input.hash !== 'string')
          throw bad('password and hash must be strings', 'bad_shape');
        const verdict = await passwords.verify(input.password, input.hash);
        return { ok: verdict.ok, needs_rehash: verdict.needsRehash };
      }
      if (method !== 'compare') throw new HostError('unknown_method', `method crypto.${String(method)} does not exist`);
      if (typeof input?.a !== 'string' || typeof input?.b !== 'string')
        throw bad('a and b must be strings', 'bad_shape');
      return crypto.timingSafeEqual(digest(Buffer.from(input.a, 'utf8')), digest(Buffer.from(input.b, 'utf8')));
    },
  };
}

/**
 * @param {{
 *   audit: any,
 *   scope?: (plugin: string) => { tenant: string | null, store: string | null },
 * }} [options]
 */
export function createAuditArea(options) {
  const { audit, scope } = options ?? {};
  return {
    async call(plugin, _method, args) {
      const [input] = args;
      if (input === null || typeof input !== 'object' || typeof input.action !== 'string' || !ACTION.test(input.action))
        throw bad('action is not valid', 'bad_action');
      if (input.target !== undefined && input.target !== null && typeof input.target !== 'string')
        throw bad('target must be a string or null', 'bad_target');
      checkShape(input);
      let entryScope;
      if (typeof scope === 'function') {
        const current = normalizeScope(scope(plugin));
        entryScope =
          current.tenant === PLATFORM_SCOPE.tenant && current.store === PLATFORM_SCOPE.store
            ? undefined
            : { tenantId: current.tenant, storeId: current.store };
      }
      // The plugin namespace is added here, so a plugin can never write an entry that looks like a core action.
      await audit.recordNow({
        actor: { type: 'plugin', id: plugin },
        action: `plugin.${input.action}`,
        target: input.target ?? null,
        outcome: 'success',
        details: { details: input.details ?? null },
        ...(entryScope ? { scope: entryScope } : {}),
      });
      return { recorded: true };
    },
  };
}

export function createI18nArea() {
  const translations = new Map();
  return {
    call(plugin, _method, args) {
      const [key, options = {}] = args;
      if (typeof key !== 'string') throw bad('key must be a string', 'bad_key');
      if (options === null || typeof options !== 'object') throw bad('options must be an object', 'bad_shape');
      const text = translations.get(`${plugin}|${options.locale ?? 'en'}`)?.[key] ?? key;
      return text.replace(/\{([a-z_]+)\}/g, (whole, name) =>
        options.vars?.[name] === undefined ? whole : String(options.vars[name]),
      );
    },
    set(plugin, locale, map) {
      translations.set(`${plugin}|${locale}`, { ...map });
    },
  };
}
