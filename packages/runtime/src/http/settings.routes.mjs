// Staff settings API: list and set declared plain settings and write-only secrets for a plugin or core.
import { CORE_SETTINGS, checkValue, declaredFor } from '../settings/declared.mjs';
import { actorOf, guarded, resolveScope } from './admin-support.mjs';
import { HttpError } from './errors.mjs';
import { defineRoute, STAGES } from './route.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const SCOPE = text(64);
const OWNER = text(80);
const KEY = text(80);

function scopeFrom(ids) {
  return {
    ...(ids.tenant_id !== undefined ? { tenant_id: ids.tenant_id } : {}),
    ...(ids.store_id !== undefined ? { store_id: ids.store_id } : {}),
  };
}

async function plainView(settings, store, { owner, declared, scope }) {
  const key = declared.key;
  if (scope.storeId) {
    const atStore = await settings.get(store, { owner, key, scope });
    if (atStore !== undefined) {
      return {
        key,
        type: declared.type,
        label: declared.label ?? null,
        required: declared.required === true,
        values: declared.values ?? undefined,
        source: 'store',
        value: atStore,
      };
    }
  }
  if (scope.tenantId) {
    const atTenant = await settings.get(store, { owner, key, scope: { tenantId: scope.tenantId } });
    if (atTenant !== undefined) {
      return {
        key,
        type: declared.type,
        label: declared.label ?? null,
        required: declared.required === true,
        values: declared.values ?? undefined,
        source: 'tenant',
        value: atTenant,
      };
    }
  }
  const atPlatform = await settings.get(store, { owner, key });
  if (atPlatform !== undefined) {
    return {
      key,
      type: declared.type,
      label: declared.label ?? null,
      required: declared.required === true,
      values: declared.values ?? undefined,
      source: 'platform',
      value: atPlatform,
    };
  }
  if (declared.default !== undefined) {
    return {
      key,
      type: declared.type,
      label: declared.label ?? null,
      required: declared.required === true,
      values: declared.values ?? undefined,
      source: 'default',
      value: declared.default,
    };
  }
  return {
    key,
    type: declared.type,
    label: declared.label ?? null,
    required: declared.required === true,
    values: declared.values ?? undefined,
    source: 'unset',
    value: null,
  };
}

function declarationsOf(owner, manifest) {
  if (owner === 'core') return CORE_SETTINGS.filter((item) => item.managed_by === undefined);
  return manifest?.settings ?? [];
}

export function createSettingsRoutes(get) {
  const read = { permission: 'setting:read' };
  const write = { permission: 'setting:write' };
  const common = { stages: STAGES };

  return [
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/settings/:owner',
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
      scope: ({ query }) => scopeFrom(query),
      handler: guarded(async (ctx) => {
        const { store, settings, vault, manifestOf } = get();
        const owner = ctx.params.owner;
        const manifest = owner === 'core' ? null : manifestOf(owner);
        if (owner !== 'core' && manifest === null) throw new HttpError('not_found', `Plugin ${owner} is not loaded.`);
        const scope = await resolveScope(store, ctx.query, { tenantOnly: true });
        const secrets = await vault.list(store, { owner });
        const byName = new Map(secrets.map((row) => [row.name, row]));
        const settingsOut = [];
        for (const declared of declarationsOf(owner, manifest)) {
          if (declared.type === 'secret') {
            const meta = byName.get(declared.key);
            settingsOut.push({
              key: declared.key,
              type: 'secret',
              label: declared.label ?? null,
              has_value: meta !== undefined,
              updated_at: meta?.updatedAt ?? null,
            });
            continue;
          }
          settingsOut.push(await plainView(settings, store, { owner, declared, scope }));
        }
        return { body: { owner, settings: settingsOut } };
      }),
    }),
    defineRoute({
      ...common,
      method: 'PUT',
      path: '/api/settings/:owner/:key',
      policy: write,
      idempotency: 'optional',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['owner', 'key'],
          properties: { owner: OWNER, key: KEY },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['value'],
          properties: {
            value: {
              anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
            },
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      scope: ({ body }) => scopeFrom(body),
      handler: guarded(async (ctx) => {
        const { store, settings, host, manifestOf } = get();
        const owner = ctx.params.owner;
        const key = ctx.params.key;
        const manifest = owner === 'core' ? null : manifestOf(owner);
        if (owner !== 'core' && manifest === null) throw new HttpError('not_found', `Plugin ${owner} is not loaded.`);
        const declared = declaredFor(owner, manifest, key);
        if (declared === null) throw new HttpError('bad_input', `${key} is not a declared setting of ${owner}.`);
        const value = checkValue(declared, ctx.body.value);
        const actor = actorOf(ctx);
        if (declared.type === 'secret') {
          if (ctx.body.tenant_id !== undefined || ctx.body.store_id !== undefined) {
            throw new HttpError('bad_input', 'Secret settings are instance-wide; leave tenant_id and store_id out.');
          }
          await host.setSecret(owner, key, value, actor);
          return { body: { owner, key, type: 'secret', has_value: true } };
        }
        if (owner === 'core' && declared.scope === 'platform') {
          if (ctx.body.tenant_id !== undefined || ctx.body.store_id !== undefined) {
            throw new HttpError('bad_input', 'This setting is instance-wide; leave tenant_id and store_id out.');
          }
          await store.transaction((tx) =>
            settings.set(tx, {
              owner,
              key,
              value,
              scope: {},
              actor,
              requestId: ctx.requestId,
            }),
          );
          return { body: { owner, key, type: declared.type, level: 'platform' } };
        }
        const scope = await resolveScope(store, ctx.body, { tenantOnly: true });
        if (owner === 'core') {
          if (scope.storeId === null) throw new HttpError('bad_input', 'This setting belongs to one store.');
          await store.transaction((tx) =>
            settings.set(tx, { owner, key, value, scope, actor, requestId: ctx.requestId }),
          );
        } else {
          await host.setSetting(owner, key, value, actor, scope);
        }
        return {
          body: { owner, key, type: declared.type, level: scope.storeId ? 'store' : 'tenant' },
        };
      }),
    }),
  ];
}

export const routes = createSettingsRoutes(() => {
  throw new Error('the settings routes are not bound to the kernel');
});
