// Own sessions (list, end one, end all others) and the administrator end-all. Answers carry no token, no hash and no raw
// user agent.
import { clearSessionCookie } from '../auth/cookies.mjs';
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

// Ordered patterns, first match wins. Edge, Opera and Chrome all say "Chrome", so the specific names come first. Android
// says "Linux" and iPhone says "Mac OS X", so those come before their generic names.
const BROWSERS = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS = [
  [/Windows/, 'Windows'],
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux|X11/, 'Linux'],
];

/** Pure: a short device text from a stored user agent. Only the first 200 characters are looked at. */
export function describeDevice(userAgent) {
  if (typeof userAgent !== 'string' || userAgent === '') return 'Unknown device';
  const text = userAgent.slice(0, 200);
  const browser = BROWSERS.find(([pattern]) => pattern.test(text))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(text))?.[1];
  if (browser !== undefined && system !== undefined) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}

const view = (row, currentId) => ({
  id: row.id,
  created_at: row.created_at,
  last_seen_at: row.last_seen_at,
  expires_at: row.expires_at,
  address: row.ip,
  device: describeDevice(row.user_agent),
  current: row.id === currentId,
});

const ADMIN_STAGES = STAGES.filter((stage) => stage !== 'setup');

export function createRoutes(get) {
  const self = { authenticated: true };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/auth/sessions',
      stages: ADMIN_STAGES,
      policy: self,
      handler: guarded(async (ctx) => {
        const { store, auth } = get();
        const rows = await auth.sessions.listForIdentity(store, ctx.actor.id);
        return { body: { sessions: rows.map((row) => view(row, ctx.actor.sessionId)) } };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/auth/sessions/:id',
      stages: ADMIN_STAGES,
      policy: self,
      idempotency: 'none',
      handler: guarded(async (ctx) => {
        const { store, audit, auth } = get();
        const current = ctx.params.id === ctx.actor.sessionId;
        const done = await store.transaction(async (tx) => {
          const revoked = await auth.sessions.revokeOwn(tx, {
            identityId: ctx.actor.id,
            sessionId: ctx.params.id,
          });
          if (revoked)
            await audit.record(tx, {
              actor: actorOf(ctx),
              action: 'auth.session_revoked',
              target: `session:${ctx.params.id}`,
              details: { current },
              requestId: ctx.requestId,
            });
          return revoked;
        });
        if (!done) throw new HttpError('not_found', 'No such session.');
        return { status: 204, headers: current ? { 'set-cookie': [clearSessionCookie()] } : undefined };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/auth/sessions/revoke-others',
      stages: ADMIN_STAGES,
      policy: self,
      idempotency: 'required',
      handler: guarded(async (ctx) => {
        const { store, audit, auth } = get();
        const revoked = await store.transaction(async (tx) => {
          const count = await auth.sessions.revokeOthers(tx, {
            identityId: ctx.actor.id,
            keepSessionId: ctx.actor.sessionId,
          });
          await audit.record(tx, {
            actor: actorOf(ctx),
            action: 'auth.sessions_revoked_others',
            target: `identity:${ctx.actor.id}`,
            details: { count },
            requestId: ctx.requestId,
          });
          return count;
        });
        return { body: { revoked } };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/users/:id/sessions',
      stages: ADMIN_STAGES,
      policy: { permission: 'actor:write' },
      idempotency: 'required',
      handler: guarded(async (ctx) => {
        const { store, audit, auth } = get();
        if ((await auth.identities.getById(store, ctx.params.id)) === null)
          throw new HttpError('not_found', 'No such user.');
        const revoked = await store.transaction(async (tx) => {
          const count = await auth.sessions.revokeAll(tx, ctx.params.id);
          await audit.record(tx, {
            actor: actorOf(ctx),
            action: 'auth.sessions_revoked_by_admin',
            target: `identity:${ctx.params.id}`,
            details: { count },
            requestId: ctx.requestId,
          });
          return count;
        });
        return { body: { revoked } };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the session routes are not bound to the kernel');
});
