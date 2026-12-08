// Wires identities, sessions, sign-in, links and the outbox into the one object the kernel assembly and the routes use.
import { createSessionAuthenticator } from './authenticate.mjs';
import { cookieModeFor } from './cookies.mjs';
import { createIdentities } from './identities.mjs';
import { ipNotAllowed } from './ip-allow.mjs';
import { createLinks } from './links.mjs';
import { createOutbox } from './outbox.mjs';
import { createRateLimiter } from './rate-limit.mjs';
import { createSessions } from './sessions.mjs';
import { createSignIn } from './signin.mjs';

export function createAuthService({
  store,
  audit,
  clock = () => new Date(),
  publicUrl = null,
  sessionAbsoluteMs,
  sessionIdleMs,
  sessionKeepMs,
  lockout,
  ipLimit = { max: 30, windowMs: 600_000 },
  resetLimit = { max: 10, windowMs: 3_600_000 },
  linkBases = {},
  beforeDisable,
  afterCreate,
  mfa = null,
  ipAllowed = null,
}) {
  const now = () => clock().getTime();
  const ipLimiter = createRateLimiter({ ...ipLimit, clock: now });
  const resetLimiter = createRateLimiter({ ...resetLimit, clock: now });
  const identities = createIdentities({ audit, clock, beforeDisable, afterCreate });
  const sessions = createSessions({
    store,
    clock,
    absoluteMs: sessionAbsoluteMs,
    idleMs: sessionIdleMs,
    keepMs: sessionKeepMs,
  });
  const outbox = createOutbox({ clock });
  const links = createLinks({ store, audit, identities, outbox, resetLimiter, clock, linkBases });
  const { signIn: checkedSignIn } = createSignIn({ store, audit, sessions, ipLimiter, clock, lockout, mfa });

  // Before the password, before the attempt charge, before any lookup by email, so the answer is the same for every account.
  const signIn = async (input) => {
    if (ipAllowed !== null && !(await ipAllowed({ type: 'staff', ip: input.ip ?? null }))) throw ipNotAllowed(input.ip);
    return checkedSignIn(input);
  };

  async function signOut({ sessionId, actor, requestId }) {
    if (sessionId === undefined) return false;
    return store.transaction(async (tx) => {
      const revoked = await sessions.revoke(tx, sessionId);
      if (revoked)
        await audit.record(tx, {
          actor: actor ?? { type: 'system' },
          action: 'auth.sign_out',
          target: `session:${sessionId}`,
          details: {},
          requestId,
        });
      return revoked;
    });
  }

  const whoAmI = (actor) => identities.getById(store, actor.id);
  const purge = async () => ({
    sessions: await sessions.purgeExpired(),
    tokens: await links.purge(),
    outbox: await outbox.purge(store),
  });

  return Object.freeze({
    identities,
    sessions,
    outbox,
    links,
    signIn,
    signOut,
    whoAmI,
    purge,
    authenticate: createSessionAuthenticator({ sessions, ipAllowed }),
    cookieMode: cookieModeFor(publicUrl),
  });
}
