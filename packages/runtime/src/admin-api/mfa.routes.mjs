// MFA enrollment, verification and management routes.

import { serializeSessionCookie } from '../auth/cookies.mjs';
import { toHttpError } from '../auth/errors.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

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
const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const signedIn = { authenticated: true };
const common = { stages: afterSetup, idempotency: 'none' };

async function identityFromStore(reader, identityId) {
  const row = await reader.get(
    `SELECT id, email, display_name, actor_type, email_verified, auth_epoch, status FROM identities WHERE id = ?`,
    [identityId],
  );
  if (row === null || row.status !== 'active') return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    actorType: row.actor_type,
    emailVerified: row.email_verified === 1,
    authEpoch: Number(row.auth_epoch),
  };
}

export function createRoutes(get) {
  return [
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/auth/mfa/verify',
      gateExempt: true,
      policy: { public: true, reason: 'sign-in: the challenge token in the body is the credential' },
      schema: {
        body: body(['challenge'], {
          challenge: text(200, 20),
          code: text(16, 6),
          recovery_code: text(32, 8),
          mode: { type: 'string', enum: ['cookie', 'bearer'] },
        }),
      },
      handler: guarded(async (ctx) => {
        const { auth, mfa, store, audit } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const mode = ctx.body.mode ?? (auth.cookieMode ? 'cookie' : 'bearer');
        if (mode === 'cookie' && !auth.cookieMode) {
          throw new HttpError('bad_input', 'Cookie sessions need an https or localhost public URL; use mode "bearer".');
        }
        const hasCode = typeof ctx.body.code === 'string' && ctx.body.code !== '';
        const hasRecovery = typeof ctx.body.recovery_code === 'string' && ctx.body.recovery_code !== '';
        if (hasCode === hasRecovery) {
          throw new HttpError('bad_input', 'Provide either code or recovery_code.');
        }
        const challenge = await mfa.consumeChallenge(ctx.body.challenge);
        if (challenge === null) {
          throw new HttpError('unauthenticated', 'Invalid credentials.');
        }
        let accepted = null;
        try {
          if (hasCode) {
            const check = await mfa.verifyTotpCode(challenge.identityId, ctx.body.code);
            if (!check.ok) {
              await mfa.bumpChallengeAttempt(challenge.id);
              await mfa.registerFailure(challenge.identityId);
              throw new HttpError('unauthenticated', 'Invalid credentials.');
            }
            accepted = await store.transaction(async (tx) => {
              if (!(await mfa.acceptTotp(tx, challenge.identityId, check.step))) return null;
              await mfa.clearFailures(tx, challenge.identityId);
              await mfa.markChallengeConsumed(tx, challenge.id);
              const who = await identityFromStore(tx, challenge.identityId);
              if (who === null) return null;
              const created = await auth.sessions.create(tx, {
                identityId: who.id,
                authEpoch: who.authEpoch,
                ip: ctx.ip,
                userAgent: ctx.headers['user-agent'],
                scope: 'full',
              });
              await audit.record(tx, {
                actor: { type: who.actorType, id: who.id },
                action: 'auth.mfa_verified',
                target: `session:${created.id}`,
                outcome: 'success',
                details: { method: 'totp', ip: ctx.ip },
                requestId: ctx.requestId,
              });
              return { who, created };
            });
          } else {
            const check = await mfa.verifyRecoveryCode(challenge.identityId, ctx.body.recovery_code);
            if (!check.ok) {
              await mfa.bumpChallengeAttempt(challenge.id);
              await mfa.registerFailure(challenge.identityId);
              throw new HttpError('unauthenticated', 'Invalid credentials.');
            }
            accepted = await store.transaction(async (tx) => {
              if (!(await mfa.acceptRecovery(tx, challenge.identityId, check.codeId))) return null;
              await mfa.clearFailures(tx, challenge.identityId);
              await mfa.markChallengeConsumed(tx, challenge.id);
              const who = await identityFromStore(tx, challenge.identityId);
              if (who === null) return null;
              const created = await auth.sessions.create(tx, {
                identityId: who.id,
                authEpoch: who.authEpoch,
                ip: ctx.ip,
                userAgent: ctx.headers['user-agent'],
                scope: 'full',
              });
              await audit.record(tx, {
                actor: { type: who.actorType, id: who.id },
                action: 'auth.mfa_recovery_used',
                target: `session:${created.id}`,
                outcome: 'success',
                details: { ip: ctx.ip },
                requestId: ctx.requestId,
              });
              return { who, created };
            });
          }
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw error;
        }
        if (accepted === null) {
          await mfa.bumpChallengeAttempt(challenge.id);
          await mfa.registerFailure(challenge.identityId);
          throw new HttpError('unauthenticated', 'Invalid credentials.');
        }
        const session = {
          identity: accepted.who,
          token: accepted.created.token,
          expiresAt: accepted.created.expiresAt,
          maxAgeSeconds: accepted.created.maxAgeSeconds,
        };
        const out = shape(session, mode);
        return { status: 200, headers: out.headers, body: { identity: view(session.identity), ...out.body } };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/mfa/totp/begin',
      stages: afterSetup,
      policy: signedIn,
      idempotency: 'none',
      handler: guarded(async (ctx) => {
        const { mfa } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const started = await mfa.begin(ctx.actor.id);
        return { status: 200, body: started };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/mfa/totp/confirm',
      stages: afterSetup,
      policy: signedIn,
      idempotency: 'none',
      schema: { body: body(['code'], { code: text(16, 6) }) },
      handler: guarded(async (ctx) => {
        const { mfa } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const result = await mfa.confirm(ctx.actor.id, ctx.body.code, { sessionId: ctx.actor.sessionId });
        return { status: 200, body: result };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/mfa',
      stages: afterSetup,
      policy: signedIn,
      handler: guarded(async (ctx) => {
        const { mfa } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const status = await mfa.status(ctx.actor.id);
        return {
          status: 200,
          body: {
            enrolled: status.enrolled,
            pending: status.pending,
            required: status.required,
            recovery_codes_left: status.recovery_codes_left,
          },
        };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/mfa/recovery-codes/regenerate',
      stages: afterSetup,
      policy: signedIn,
      idempotency: 'none',
      schema: { body: body(['code'], { code: text(32, 6) }) },
      handler: guarded(async (ctx) => {
        const { mfa } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const result = await mfa.regenerate(ctx.actor.id, ctx.body.code);
        return { status: 200, body: result };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/mfa/totp',
      stages: afterSetup,
      policy: signedIn,
      idempotency: 'none',
      schema: { body: body(['code'], { code: text(16, 6) }) },
      handler: guarded(async (ctx) => {
        const { mfa } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        try {
          await mfa.disable(ctx.actor.id, ctx.body.code);
        } catch (error) {
          if (error?.code === 'auth_guard') {
            throw new HttpError('precondition_failed', error.message, { details: { reason: 'mfa_required_by_role' } });
          }
          throw error;
        }
        return { status: 204 };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the MFA routes are not bound to the kernel');
});
