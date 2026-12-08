// Generated settings forms: list groups, read schema/values, dry-run validate, and save with conflict detection.
import { createHash } from 'node:crypto';
import { actorOf, guarded, resolveScope } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { checkValue, declaredFor } from '../settings/declared.mjs';
import { scopeKey } from '../settings/settings.mjs';
import {
  compileForm,
  FORM_BODY_MAX_BYTES,
  FORM_VALUES_MAX_KEYS,
  loadGroup,
  mergeValues,
  validateValues,
} from './settings/form.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const SCOPE = text(64);
const OWNER = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,79}$', minLength: 1, maxLength: 80 };

const valuesSchema = {
  type: 'object',
  maxProperties: FORM_VALUES_MAX_KEYS,
  additionalProperties: {
    anyOf: [
      { type: 'string', maxLength: 65536 },
      { type: 'number' },
      { type: 'boolean' },
      { type: 'null' },
      { type: 'array' },
      { type: 'object' },
    ],
  },
};

const secretsSchema = {
  type: 'object',
  maxProperties: 100,
  additionalProperties: {
    anyOf: [{ type: 'string', minLength: 1, maxLength: 4096 }, { type: 'null' }],
  },
};

function activePlugin(get, name) {
  const { loader, manifestOf } = get();
  const api = loader?.core ?? loader;
  const view = api?.get?.(name) ?? null;
  if (view === null || view.state !== 'active') return null;
  const manifest = manifestOf?.(name) ?? api?.manifestOf?.(name) ?? null;
  const bundle = api?.bundleOf?.(name) ?? null;
  if (manifest === null || bundle?.dir == null) return null;
  return { name, dir: bundle.dir, manifest };
}

function listActivePlugins(get) {
  const { loader, manifestOf } = get();
  const api = loader?.core ?? loader;
  if (!api || typeof api.list !== 'function') return [];
  const out = [];
  for (const plugin of api.list()) {
    if (plugin.state !== 'active') continue;
    const found = activePlugin(get, plugin.name);
    if (found) out.push(found);
    else {
      const manifest = manifestOf?.(plugin.name) ?? api.manifestOf?.(plugin.name) ?? null;
      if (manifest) out.push({ name: plugin.name, dir: null, manifest });
    }
  }
  return out;
}

async function readPlainValue(settings, store, { owner, key, scope }) {
  if (scope.storeId) {
    const atStore = await settings.get(store, { owner, key, scope });
    if (atStore !== undefined) return atStore;
  }
  if (scope.tenantId) {
    const atTenant = await settings.get(store, { owner, key, scope: { tenantId: scope.tenantId } });
    if (atTenant !== undefined) return atTenant;
  }
  const atPlatform = await settings.get(store, { owner, key });
  if (atPlatform !== undefined) return atPlatform;
  const declared = declaredFor(owner, null, key);
  return declared?.default;
}

async function loadStoredState(services, { owner, compiled, scope }) {
  const { store, settings, vault } = services;
  const values = {};
  const secrets = {};
  const versions = [];
  let changedAt = null;

  const secretMeta = new Map((await vault.list(store, { owner })).map((row) => [row.name, row]));

  for (const setting of compiled.settings) {
    if (compiled.secretKeys.has(setting.key)) {
      const meta = secretMeta.get(setting.key);
      secrets[setting.key] = { set: meta !== undefined };
      if (meta?.updatedAt) {
        versions.push(`${setting.key}:${meta.updatedAt}`);
        if (changedAt === null || meta.updatedAt > changedAt) changedAt = meta.updatedAt;
      }
      continue;
    }
    const value = await readPlainValue(settings, store, { owner, key: setting.key, scope });
    if (value !== undefined) values[setting.key] = value;
    const row = await store.get(
      'SELECT version, updated_at FROM settings WHERE scope_key = ? AND owner = ? AND setting_key = ?',
      [scopeKey(scope), owner, setting.key],
    );
    if (row) {
      versions.push(`${setting.key}:${row.version}`);
      if (changedAt === null || row.updated_at > changedAt) changedAt = row.updated_at;
    }
  }

  versions.sort();
  const digest = createHash('sha256').update(versions.join('|')).digest('hex').slice(0, 16);
  return { values, secrets, version: `v1:${digest}`, changedAt };
}

function formVersionNeedsAttention(compiled, values, secrets) {
  for (const setting of compiled.settings) {
    if (compiled.secretKeys.has(setting.key)) {
      if (setting.required === true && secrets[setting.key]?.set !== true) return true;
      continue;
    }
    if (setting.required === true && values[setting.key] === undefined) return true;
  }
  const check = validateValues(compiled, values, {
    storedSecrets: Object.fromEntries(Object.entries(secrets).map(([key, meta]) => [key, meta.set === true])),
  });
  return check.valid !== true;
}

async function resolveOwnerGroup(get, owner) {
  if (owner === 'core') {
    const group = loadGroup({ owner: 'core' });
    const compiled = compileForm(group);
    return { group, compiled, plugin: null };
  }
  const plugin = activePlugin(get, owner);
  if (plugin === null) return null;
  const group = loadGroup({ owner, manifest: plugin.manifest, pluginDir: plugin.dir });
  const compiled = group.error ? { ok: false, error: group.error } : compileForm(group);
  return { group, compiled, plugin };
}

export function createRoutes(get) {
  const read = { permission: 'setting:read' };
  const write = { permission: 'setting:write' };

  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/settings-form',
      stages: afterSetup,
      policy: read,
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: guarded(async (ctx) => {
        const services = get();
        const scope = await resolveScope(services.store, ctx.query ?? {});
        const groups = [];

        const core = await resolveOwnerGroup(get, 'core');
        if (core.group.source !== 'none') {
          let attention = false;
          let changed_at = null;
          let error = core.group.error;
          if (core.compiled.ok) {
            const state = await loadStoredState(services, {
              owner: 'core',
              compiled: core.compiled.compiled,
              scope,
            });
            attention = formVersionNeedsAttention(core.compiled.compiled, state.values, state.secrets);
            changed_at = state.changedAt;
          } else {
            error = core.compiled.error;
            attention = true;
          }
          groups.push({
            owner: 'core',
            title_key: 'settings.group.platform',
            source: 'core',
            attention,
            changed_at,
            error,
          });
        }

        for (const plugin of listActivePlugins(get).sort((a, b) => a.name.localeCompare(b.name))) {
          const group = loadGroup({ owner: plugin.name, manifest: plugin.manifest, pluginDir: plugin.dir });
          if (group.source === 'none') continue;
          const compiled = group.error ? { ok: false, error: group.error } : compileForm(group);
          let attention = Boolean(group.error) || !compiled.ok;
          let changed_at = null;
          if (compiled.ok) {
            const state = await loadStoredState(services, {
              owner: plugin.name,
              compiled: compiled.compiled,
              scope,
            });
            attention = formVersionNeedsAttention(compiled.compiled, state.values, state.secrets);
            changed_at = state.changedAt;
          }
          groups.push({
            owner: plugin.name,
            title_key: group.title_key,
            source: group.source,
            attention,
            changed_at,
            error: group.error ?? (compiled.ok ? null : compiled.error),
          });
        }

        return { body: { groups } };
      }),
    }),

    defineRoute({
      method: 'GET',
      path: '/api/admin/settings-form/:owner',
      stages: afterSetup,
      policy: read,
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['owner'],
          properties: { owner: OWNER },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: guarded(async (ctx) => {
        const services = get();
        const owner = ctx.params.owner;
        const resolved = await resolveOwnerGroup(get, owner);
        if (resolved === null) throw new HttpError('not_found', `Plugin ${owner} is not loaded.`);
        const { group, compiled, plugin } = resolved;
        if (group.source === 'none') throw new HttpError('not_found', `No settings form for ${owner}.`);

        const scope = await resolveScope(services.store, ctx.query ?? {});
        const canWrite = await ctx.can('setting:write');

        if (!compiled.ok) {
          return {
            body: {
              owner,
              source: group.source,
              schema: null,
              ui_schema: {},
              values: {},
              secrets: {},
              version: 'v1:0000000000000000',
              readonly: !canWrite,
              actions: [],
              error: compiled.error,
            },
          };
        }

        const state = await loadStoredState(services, { owner, compiled: compiled.compiled, scope });
        const filteredActions = [];
        for (const action of plugin?.manifest?.actions ?? []) {
          if (action.scope !== 'settings') continue;
          if (typeof action.permission === 'string' && !(await ctx.can(action.permission))) continue;
          filteredActions.push({
            id: action.id,
            label_key: action.label_key ?? `${owner}.actions.${action.id}`,
            route: action.route,
            method: action.method ?? 'POST',
            permission: action.permission,
            needs_saved_values: action.uses_unsaved_values !== true,
          });
        }

        return {
          body: {
            owner,
            source: group.source,
            schema: compiled.compiled.schema,
            ui_schema: compiled.compiled.ui_schema,
            values: state.values,
            secrets: state.secrets,
            version: state.version,
            readonly: !canWrite,
            actions: filteredActions,
            error: null,
          },
        };
      }),
    }),

    defineRoute({
      method: 'POST',
      path: '/api/admin/settings-form/:owner/validate',
      stages: afterSetup,
      policy: write,
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['owner'],
          properties: { owner: OWNER },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['values'],
          properties: {
            values: valuesSchema,
            secrets: secretsSchema,
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: guarded(async (ctx) => {
        if (Buffer.byteLength(JSON.stringify(ctx.body ?? {})) > FORM_BODY_MAX_BYTES) {
          throw new HttpError('bad_input', `Request body must be at most ${FORM_BODY_MAX_BYTES} bytes.`);
        }
        const services = get();
        const owner = ctx.params.owner;
        const resolved = await resolveOwnerGroup(get, owner);
        if (resolved === null || resolved.group.source === 'none') {
          throw new HttpError('not_found', `No settings form for ${owner}.`);
        }
        if (!resolved.compiled.ok) throw new HttpError('bad_input', resolved.compiled.error);
        const scope = await resolveScope(services.store, ctx.body);
        const state = await loadStoredState(services, {
          owner,
          compiled: resolved.compiled.compiled,
          scope,
        });
        const merged = mergeValues(state.values, ctx.body.values);
        const result = validateValues(resolved.compiled.compiled, merged, {
          secrets: ctx.body.secrets ?? {},
          storedSecrets: Object.fromEntries(
            Object.entries(state.secrets).map(([key, meta]) => [key, meta.set === true]),
          ),
        });
        return { body: { valid: result.valid, errors: result.errors } };
      }),
    }),

    defineRoute({
      method: 'PUT',
      path: '/api/admin/settings-form/:owner',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['owner'],
          properties: { owner: OWNER },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['values', 'expected_version'],
          properties: {
            values: valuesSchema,
            secrets: secretsSchema,
            expected_version: text(80),
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: guarded(async (ctx) => {
        if (Buffer.byteLength(JSON.stringify(ctx.body ?? {})) > FORM_BODY_MAX_BYTES) {
          throw new HttpError('bad_input', `Request body must be at most ${FORM_BODY_MAX_BYTES} bytes.`);
        }
        const services = get();
        const { store, settings, vault, audit } = services;
        const owner = ctx.params.owner;
        const resolved = await resolveOwnerGroup(get, owner);
        if (resolved === null || resolved.group.source === 'none') {
          throw new HttpError('not_found', `No settings form for ${owner}.`);
        }
        if (!resolved.compiled.ok) throw new HttpError('bad_input', resolved.compiled.error);
        const compiled = resolved.compiled.compiled;
        const scope = await resolveScope(store, ctx.body);
        const state = await loadStoredState(services, { owner, compiled, scope });

        if (ctx.body.expected_version !== state.version) {
          throw new HttpError('conflict', 'The settings form was changed by someone else.', {
            details: {
              current_version: state.version,
              values: state.values,
            },
          });
        }

        const merged = mergeValues(state.values, ctx.body.values);
        const result = validateValues(compiled, merged, {
          secrets: ctx.body.secrets ?? {},
          storedSecrets: Object.fromEntries(
            Object.entries(state.secrets).map(([key, meta]) => [key, meta.set === true]),
          ),
        });
        if (!result.valid) {
          throw new HttpError('bad_input', 'Settings values are not valid.', { details: { errors: result.errors } });
        }

        const actor = actorOf(ctx);
        const changedKeys = [];
        const incomingSecrets = ctx.body.secrets ?? {};

        await store.transaction(async (tx) => {
          for (const key of Object.keys(compiled.schema.properties ?? {})) {
            if (compiled.secretKeys.has(key)) {
              if (!Object.hasOwn(incomingSecrets, key)) continue;
              const supplied = incomingSecrets[key];
              if (supplied === null) {
                if (state.secrets[key]?.set === true) {
                  await vault.remove(tx, { owner, name: key });
                  changedKeys.push(key);
                }
                continue;
              }
              await settings.setSecret(tx, {
                owner,
                key,
                plaintext: supplied,
                scope: {},
                actor,
                requestId: ctx.requestId,
              });
              changedKeys.push(key);
              continue;
            }

            if (!Object.hasOwn(ctx.body.values, key)) continue;
            const next = ctx.body.values[key];
            const previous = state.values[key];
            if (Object.is(previous, next) || JSON.stringify(previous) === JSON.stringify(next)) continue;
            const declared = declaredFor(owner, resolved.plugin?.manifest ?? null, key);
            if (declared === null) throw new HttpError('bad_input', `${key} is not a declared setting.`);
            checkValue(declared, next);
            const writeScope = owner === 'core' && declared.scope === 'platform' ? {} : scope;
            await settings.set(tx, {
              owner,
              key,
              value: next,
              scope: writeScope,
              actor,
              requestId: ctx.requestId,
            });
            changedKeys.push(key);
          }

          if (changedKeys.length > 0) {
            await audit.record(tx, {
              actor,
              action: 'settings.form_saved',
              target: owner,
              scope,
              requestId: ctx.requestId,
              details: { owner, keys: changedKeys },
            });
          }
        });

        const nextState = await loadStoredState(services, { owner, compiled, scope });
        return { body: { version: nextState.version } };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the settings form routes are not bound to the kernel');
});
