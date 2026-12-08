// Wires identities, sessions, sign-in, links and the outbox into the one object the kernel assembly and the routes use.
import { normalizeEmail } from '../store/normalize.mjs';
import { createSessionAuthenticator } from './authenticate.mjs';
import { cookieModeFor } from './cookies.mjs';
import { AuthError } from './errors.mjs';
import { createIdentities } from './identities.mjs';
import { createIdentityLinks } from './identity-links.mjs';
import { ipNotAllowed } from './ip-allow.mjs';
import { createLinks } from './links.mjs';
import { createOutbox } from './outbox.mjs';
import { LOGIN_PROVIDER_LOCAL_ONLY_SETTING } from './provider-setting.mjs';
import { createRateLimiter } from './rate-limit.mjs';
import { createSessions } from './sessions.mjs';
import { createSignIn } from './signin.mjs';

const invalid = () => new AuthError('auth_invalid_credentials', 'The email or password is not correct.');
const notLinked = () =>
  new AuthError('auth_not_linked', 'This account is not linked to the login provider.', { reason: 'not_linked' });

async function readLocalOnlyEmails(settings, store) {
  if (settings === null || settings === undefined) return [];
  const value = await settings.get(store, { ...LOGIN_PROVIDER_LOCAL_ONLY_SETTING });
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .map((item) => normalizeEmail(item.trim()));
}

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
  loginProviders = null,
  identityLinks = null,
  settings = null,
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
  const providerLinks = identityLinks ?? createIdentityLinks({ clock });
  const { signIn: checkedSignIn } = createSignIn({ store, audit, sessions, ipLimiter, clock, lockout, mfa });

  async function finishSession(tx, who, { ip, userAgent, requestId, mfaSatisfied = false, details = {} }) {
    if (mfa !== null && !mfaSatisfied && (await mfa.hasActiveFactor(who.id, tx))) {
      const challenge = await mfa.createChallenge(tx, who.id);
      await audit.record(tx, {
        actor: { type: who.actorType, id: who.id },
        action: 'auth.mfa_challenge',
        target: `identity:${who.id}`,
        outcome: 'success',
        details: { ip, ...details },
        requestId,
      });
      return { kind: 'mfa', challenge: challenge.challenge, expiresAt: challenge.expiresAt };
    }
    const enrollRequired = mfa !== null && !mfaSatisfied && (await mfa.requiredFor(who.id, tx));
    const scope = enrollRequired ? 'enroll' : 'full';
    const created = await sessions.create(tx, {
      identityId: who.id,
      authEpoch: who.authEpoch,
      ip,
      userAgent,
      scope,
    });
    await audit.record(tx, {
      actor: { type: who.actorType, id: who.id },
      action: 'auth.sign_in',
      target: `session:${created.id}`,
      outcome: 'success',
      details: { ip, scope, enroll_required: enrollRequired, ...details },
      requestId,
    });
    return {
      kind: enrollRequired ? 'enroll' : 'session',
      ...created,
      enrollRequired,
    };
  }

  async function resolveLinkedIdentity(answer) {
    const existing = await providerLinks.find(store, { provider: answer.provider, subject: answer.subject });
    if (existing !== null) {
      const who = await identities.getById(store, existing.identityId);
      if (who === null || who.status !== 'active') throw notLinked();
      return who;
    }
    if (!answer.email_verified || typeof answer.email !== 'string' || answer.email.trim() === '') {
      throw notLinked();
    }
    const normalized = normalizeEmail(answer.email.trim());
    const matches = await store.all(`SELECT id FROM identities WHERE email_normalized = ? AND status = 'active'`, [
      normalized,
    ]);
    if (matches.length !== 1) throw notLinked();
    await store.transaction(async (tx) => {
      await providerLinks.link(tx, {
        identityId: matches[0].id,
        provider: answer.provider,
        subject: answer.subject,
        emailAtLink: answer.email,
        linkedBy: 'auto-verified-email',
        actor: { type: 'system' },
        audit,
        requestId: 'auto-link',
      });
    });
    const who = await identities.getById(store, matches[0].id);
    if (who === null || who.status !== 'active') throw notLinked();
    return who;
  }

  async function providerSignIn({ email, password, ip, userAgent, requestId, method = 'password' }) {
    const attemptWindow = ipLimiter?.hit(`ip:${ip ?? 'unknown'}`);
    if (attemptWindow !== undefined && !attemptWindow.allowed) {
      if (attemptWindow.first)
        await audit.recordNow({
          actor: { type: 'anonymous' },
          action: 'auth.sign_in',
          outcome: 'denied',
          details: { reason: 'ip_rate_limited', ip },
          requestId,
        });
      throw new AuthError('auth_rate_limited', 'Too many attempts. Try again later.', {
        retryAfterSeconds: attemptWindow.retryAfterSeconds,
      });
    }
    let answer;
    try {
      answer = await loginProviders.authenticate({
        method,
        credentials: { email, password },
        ip,
        userAgent,
      });
    } catch (error) {
      if (error instanceof AuthError && error.code === 'auth_provider_unavailable') throw error;
      throw error;
    }
    if (answer.status === 'denied') {
      await audit.recordNow({
        actor: { type: 'anonymous' },
        action: 'auth.sign_in',
        outcome: 'failure',
        details: { reason: 'provider_rejected', ip },
        requestId,
      });
      throw invalid();
    }
    if (answer.status === 'challenge') {
      throw new AuthError(
        'auth_bad_input',
        'This login method needs a browser redirect that this route does not start.',
        { reason: 'provider_challenge' },
      );
    }
    const who = await resolveLinkedIdentity(answer);
    // Roles come only from the local identity; the provider answer never assigns them.
    const value = await store.transaction((tx) =>
      finishSession(tx, who, {
        ip,
        userAgent,
        requestId,
        mfaSatisfied: answer.mfa_satisfied === true,
        details: { provider: answer.provider, subject: answer.subject },
      }),
    );
    if (value.kind === 'mfa') {
      return { identity: who, mfa: { challenge: value.challenge, expiresAt: value.expiresAt } };
    }
    const session = {
      identity: who,
      token: value.token,
      expiresAt: value.expiresAt,
      maxAgeSeconds: value.maxAgeSeconds,
    };
    if (value.kind === 'enroll') session.mfa = { enroll_required: true };
    return session;
  }

  // Before the password, before the attempt charge, before any lookup by email, so the answer is the same for every account.
  const signIn = async (input) => {
    if (ipAllowed !== null && !(await ipAllowed({ type: 'staff', ip: input.ip ?? null }))) throw ipNotAllowed(input.ip);
    if (loginProviders !== null) {
      const active = await loginProviders.active();
      if (active !== null) {
        const localOnly = await readLocalOnlyEmails(settings, store);
        const email =
          typeof input.email === 'string' && input.email.trim() !== '' ? normalizeEmail(input.email.trim()) : '';
        if (email !== '' && localOnly.includes(email)) {
          return checkedSignIn(input);
        }
        return providerSignIn(input);
      }
    }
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
    identityLinks: providerLinks,
    loginProviders,
    signIn,
    signOut,
    whoAmI,
    purge,
    authenticate: createSessionAuthenticator({ sessions, ipAllowed }),
    cookieMode: cookieModeFor(publicUrl),
  });
}
