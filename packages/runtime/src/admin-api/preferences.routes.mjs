// Per-user admin preferences: locale, theme, density and keyboard shortcuts.
import { guarded, resolveScope } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { newId, nowIso } from '../store/normalize.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const LOCALE = {
  anyOf: [
    { type: 'null' },
    {
      type: 'string',
      pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$',
      minLength: 2,
      maxLength: 20,
    },
  ],
};
const THEME = { type: 'string', enum: ['system', 'light', 'dark'] };
const DENSITY = { type: 'string', enum: ['comfortable', 'compact'] };

function shape(row, defaultLocale) {
  return {
    locale: row?.locale ?? null,
    default_locale: defaultLocale,
    theme: row?.theme ?? 'system',
    density: row?.density ?? 'comfortable',
    shortcuts: row ? row.shortcuts === 1 : true,
  };
}

async function loadRow(store, scope, identityId) {
  return store.get(
    `SELECT id, locale, theme, density, shortcuts, updated_at
       FROM user_preferences
      WHERE tenant_id = ? AND store_id = ? AND identity_id = ?`,
    [scope.tenantId, scope.storeId, identityId],
  );
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/preferences',
      stages: afterSetup,
      policy: { authenticated: true },
      handler: guarded(async (ctx) => {
        const { store, config } = get();
        if (ctx.actor?.id == null) throw new HttpError('unauthenticated', 'Sign in to use this route.');
        const scope = await resolveScope(store, {});
        const row = await loadRow(store, scope, ctx.actor.id);
        return { body: shape(row, config.adminDefaultLocale ?? 'en') };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/admin/preferences',
      stages: afterSetup,
      policy: { authenticated: true },
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            locale: LOCALE,
            theme: THEME,
            density: DENSITY,
            shortcuts: { type: 'boolean' },
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store, config } = get();
        if (ctx.actor?.id == null) throw new HttpError('unauthenticated', 'Sign in to use this route.');
        const scope = await resolveScope(store, {});
        const identityId = ctx.actor.id;
        const existing = await loadRow(store, scope, identityId);
        const next = {
          locale: Object.hasOwn(ctx.body ?? {}, 'locale') ? ctx.body.locale : (existing?.locale ?? null),
          theme: ctx.body?.theme ?? existing?.theme ?? 'system',
          density: ctx.body?.density ?? existing?.density ?? 'comfortable',
          shortcuts: Object.hasOwn(ctx.body ?? {}, 'shortcuts')
            ? ctx.body.shortcuts === true
            : existing
              ? existing.shortcuts === 1
              : true,
        };
        const at = nowIso();
        if (existing === null) {
          await store.run(
            `INSERT INTO user_preferences (
               id, tenant_id, store_id, identity_id, locale, theme, density, shortcuts, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              newId(),
              scope.tenantId,
              scope.storeId,
              identityId,
              next.locale,
              next.theme,
              next.density,
              next.shortcuts ? 1 : 0,
              at,
            ],
          );
        } else {
          await store.run(
            `UPDATE user_preferences
                SET locale = ?, theme = ?, density = ?, shortcuts = ?, updated_at = ?
              WHERE id = ?`,
            [next.locale, next.theme, next.density, next.shortcuts ? 1 : 0, at, existing.id],
          );
        }
        const row = await loadRow(store, scope, identityId);
        return { body: shape(row, config.adminDefaultLocale ?? 'en') };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin preferences routes are not bound to the kernel');
});
