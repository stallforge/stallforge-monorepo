// Sign-in and account routes. Handlers read the service from ctx.services.auth, so importing this module starts nothing.
// No route here may be replayed through the idempotency store: a replay would hand out a stored session token.
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { clearSessionCookie, serializeSessionCookie } from './cookies.mjs';
import { toHttpError } from './errors.mjs';

const guarded = (fn) => async (ctx) => {
  try {
    return await fn(ctx);
  } catch (error) {
    throw toHttpError(error);
  }
};
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const body = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
const view = (who) => ({
  id: who.id,
  email: who.email,
  display_name: who.displayName,
  actor_type: who.actorType,
  email_verified: who.emailVerified,
});
const shape = (session, mode) => ({
  headers:
    mode === 'cookie' ? { 'set-cookie': [serializeSessionCookie(session.token, session.maxAgeSeconds)] } : undefined,
  body: { expires_at: session.expiresAt.toISOString(), ...(mode === 'bearer' ? { token: session.token } : {}) },
});
const signedIn = { authenticated: true };
const common = { stages: STAGES, idempotency: 'none' };

export const routes = [
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/sign-in',
    gateExempt: true,
    policy: { public: true, reason: 'sign-in: the handler checks the credentials itself' },
    schema: {
      body: body(['email', 'password'], {
        email: text(320),
        password: text(1024),
        mode: { type: 'string', enum: ['cookie', 'bearer'] },
      }),
    },
    handler: guarded(async (ctx) => {
      const auth = ctx.services.auth;
      const mode = ctx.body.mode ?? (auth.cookieMode ? 'cookie' : 'bearer');
      if (mode === 'cookie' && !auth.cookieMode)
        throw new HttpError('bad_input', 'Cookie sessions need an https or localhost public URL; use mode "bearer".');
      const session = await auth.signIn({
        email: ctx.body.email,
        password: ctx.body.password,
        ip: ctx.ip,
        userAgent: ctx.headers['user-agent'],
        requestId: ctx.requestId,
      });
      if (session.mfa?.challenge) {
        return {
          status: 200,
          body: {
            mfa_required: true,
            challenge: session.mfa.challenge,
            expires_at: session.mfa.expiresAt.toISOString(),
            methods: ['totp', 'recovery'],
          },
        };
      }
      const out = shape(session, mode);
      const body = { identity: view(session.identity), ...out.body };
      if (session.mfa?.enroll_required) body.mfa = { enroll_required: true };
      return { status: 200, headers: out.headers, body };
    }),
  }),
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/sign-out',
    gateExempt: true,
    policy: signedIn,
    handler: guarded(async (ctx) => {
      await ctx.services.auth.signOut({ sessionId: ctx.actor.sessionId, actor: ctx.actor, requestId: ctx.requestId });
      return { status: 204, headers: { 'set-cookie': [clearSessionCookie()] } };
    }),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/auth/session',
    stages: STAGES,
    policy: signedIn,
    handler: guarded(async (ctx) => {
      const who = await ctx.services.auth.whoAmI(ctx.actor);
      if (who === null) throw new HttpError('unauthenticated', 'Sign in to use this route.');
      return { body: { identity: view(who) } };
    }),
  }),
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/password-reset/request',
    policy: { public: true, reason: 'sign-in: asks for a reset link and answers the same for every email' },
    schema: { body: body(['email'], { email: text(320) }) },
    handler: guarded(async (ctx) => {
      await ctx.services.auth.links.requestPasswordReset({
        email: ctx.body.email,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { status: 202, body: { status: 'accepted' } };
    }),
  }),
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/password-reset/complete',
    policy: { public: true, reason: 'sign-in: the one-time token in the body is the credential' },
    schema: { body: body(['token', 'password'], { token: text(200, 20), password: text(1024) }) },
    handler: guarded(async (ctx) => {
      await ctx.services.auth.links.completePasswordReset({
        token: ctx.body.token,
        password: ctx.body.password,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { status: 200, body: { status: 'password_changed' } };
    }),
  }),
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/email-verification/request',
    policy: signedIn,
    handler: guarded(async (ctx) => {
      await ctx.services.auth.links.requestEmailVerification({ identityId: ctx.actor.id, requestId: ctx.requestId });
      return { status: 202, body: { status: 'accepted' } };
    }),
  }),
  defineRoute({
    ...common,
    method: 'POST',
    path: '/api/auth/email-verification/confirm',
    policy: { public: true, reason: 'sign-in: the one-time token in the body is the credential' },
    schema: { body: body(['token'], { token: text(200, 20) }) },
    handler: guarded(async (ctx) => {
      await ctx.services.auth.links.confirmEmail({ token: ctx.body.token, ip: ctx.ip, requestId: ctx.requestId });
      return { status: 200, body: { status: 'verified' } };
    }),
  }),
];
