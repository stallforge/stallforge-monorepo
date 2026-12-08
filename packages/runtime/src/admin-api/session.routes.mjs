// Session info for the signed-in admin actor only.
import { guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { CORE_POLICIES } from '../rbac/policies.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');

async function roleNames(store, actorId) {
  const rows = await store.all(
    `SELECT r.name AS role_name
       FROM assignments asg
       JOIN roles r ON r.id = asg.role_id
      WHERE asg.actor_id = ?
      ORDER BY r.name`,
    [actorId],
  );
  return rows.map((row) => row.role_name);
}

async function permissionList(rbac, actor) {
  const resolved = await rbac.resolver.resolve(actor);
  if (resolved.superuser) return [...CORE_POLICIES].sort();
  const seen = new Set();
  for (const entry of resolved.entries) {
    if (typeof entry.p === 'string' && entry.p !== '*:*') seen.add(entry.p);
  }
  return [...seen].sort();
}

async function storeName(store) {
  const row = await store.get(
    `SELECT name FROM stores WHERE status = 'active' ORDER BY default_marker IS NULL, created_at, id LIMIT 1`,
  );
  return row?.name ?? null;
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/session',
      stages: afterSetup,
      policy: { authenticated: true },
      handler: guarded(async (ctx) => {
        const { auth, rbac, store, mfaStatus } = get();
        const who = await auth.whoAmI(ctx.actor);
        if (who === null) throw new HttpError('unauthenticated', 'Sign in to use this route.');
        const resolved = await rbac.resolver.resolve(ctx.actor);
        const sessionRow =
          typeof ctx.actor.sessionId === 'string'
            ? await store.get('SELECT expires_at FROM sessions WHERE id = ?', [ctx.actor.sessionId])
            : null;
        let mfa = { enrolled: false, required: false, limited: false };
        if (typeof mfaStatus === 'function') {
          const status = await mfaStatus(who.id, ctx);
          if (status && typeof status === 'object') {
            mfa = {
              enrolled: status.enrolled === true,
              required: status.required === true,
              limited: status.limited === true,
            };
          }
        }
        return {
          body: {
            identity: {
              id: who.id,
              email: who.email,
              display_name: who.displayName,
            },
            address: ctx.ip,
            permissions: await permissionList(rbac, ctx.actor),
            roles: await roleNames(store, ctx.actor.id),
            superuser: resolved.superuser === true,
            mfa,
            session: {
              expires_at: sessionRow?.expires_at ?? null,
            },
            store: {
              name: await storeName(store),
            },
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin session routes are not bound to the kernel');
});
