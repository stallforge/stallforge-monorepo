// First-run setup: the one-time token, the first superuser in one transaction, and the headless variant.
import { AuthError, toHttpError } from '../auth/errors.mjs';
import { prepareCredential } from '../auth/identities.mjs';
import { createRateLimiter } from '../auth/rate-limit.mjs';
import { envName } from '../config/index.mjs';
import { HttpError } from '../http/errors.mjs';
import { KernelError } from '../kernel/errors.mjs';
import { reveal } from '../log/index.mjs';
import { SUPERUSER_ROLE } from '../rbac/policy.mjs';
import { hasActiveSuperuser } from './stage.mjs';
import { deleteSetupToken, issueSetupToken, setupTokenMatches } from './token.mjs';

const SYSTEM = Object.freeze({ type: 'system' });
const ANONYMOUS = Object.freeze({ type: 'anonymous' });
const notFound = () => new HttpError('not_found', 'No such route.');

export function createSetup({
  store,
  audit,
  auth,
  rbac,
  stage,
  logger,
  clock = () => new Date(),
  attempts = { max: 10, windowMs: 900_000 },
  overall = { max: 50, windowMs: 3_600_000 },
}) {
  const now = () => clock().getTime();
  const perClient = createRateLimiter({ ...attempts, clock: now });
  const everyone = createRateLimiter({ ...overall, clock: now });

  const isOpen = async () => stage.current() === 'setup' && !(await hasActiveSuperuser(store));

  // The one place the first superuser is made. Everything happens in one BEGIN IMMEDIATE transaction; any failure rolls it all back.
  /** @param {{ email: string, password: string, displayName: string, token?: string, method: string, requestId?: string }} input */
  async function createFirstSuperuser({ email, password, displayName, token, method, requestId }) {
    // The password derivation runs before the transaction: inside it, the database write lock would be held for the whole derivation.
    const credential = await prepareCredential(password);
    return store.transaction(async (tx) => {
      if (await hasActiveSuperuser(tx)) throw notFound();
      if (token !== undefined && !(await setupTokenMatches(tx, token)))
        throw new HttpError('forbidden', 'The setup token is not valid.');
      const identity = await auth.identities.create(tx, {
        email,
        displayName,
        actorType: 'staff',
        credential,
        actor: SYSTEM,
        requestId,
      });
      const role = await rbac.roles.getByName(tx, SUPERUSER_ROLE);
      await rbac.actors.assign(tx, { actorId: identity.id, roleId: role.id, actor: SYSTEM, requestId });
      await deleteSetupToken(tx);
      await stage.moveTo(tx, 'system');
      await audit.record(tx, {
        actor: SYSTEM,
        action: 'setup.complete',
        target: `actor:${identity.id}`,
        details: { method },
        requestId,
      });
      return identity;
    });
  }

  async function complete({ token, email, password, displayName, ip, requestId }) {
    if (!(await isOpen())) throw notFound();
    const key = ip ?? 'unknown';
    const gate = perClient.hit(key);
    const wide = everyone.hit('all');
    if (!gate.allowed || !wide.allowed) {
      if (gate.first || wide.first)
        await audit.recordNow({ actor: ANONYMOUS, action: 'setup.rate_limited', outcome: 'denied', requestId });
      throw new HttpError('rate_limited', 'Too many setup attempts; wait and try again.', {
        headers: { 'retry-after': String(gate.retryAfterSeconds ?? wide.retryAfterSeconds ?? 60) },
      });
    }
    if (!(await setupTokenMatches(store, token))) {
      await audit.recordNow({ actor: ANONYMOUS, action: 'setup.token_rejected', outcome: 'denied', requestId });
      throw new HttpError('forbidden', 'The setup token is not valid.');
    }
    try {
      const identity = await createFirstSuperuser({ email, password, displayName, token, method: 'token', requestId });
      perClient.reset(key);
      logger.info('setup_complete', { identity_id: identity.id, method: 'token' });
      return identity;
    } catch (error) {
      throw toHttpError(error);
    }
  }

  // Headless installs: both variables, read once, only while no superuser exists, through the same transaction.
  async function applyHeadless({ email, password }) {
    const given = [email, password].filter((value) => value !== null && value !== undefined).length;
    const names = [envName('ADMIN_EMAIL'), envName('ADMIN_PASSWORD')];
    if (await hasActiveSuperuser(store)) {
      if (given > 0)
        logger.warn('headless_admin_ignored', { reason: 'an administrator already exists', remove: names });
      return { created: false };
    }
    if (given === 0) return { created: false };
    if (given === 1)
      throw new KernelError('headless_admin_incomplete', `Set both ${names[0]} and ${names[1]}, or neither.`, 2);
    try {
      const identity = await createFirstSuperuser({
        email,
        password,
        displayName: 'Administrator',
        method: 'environment',
      });
      logger.info('setup_complete', { identity_id: identity.id, method: 'environment' });
      return { created: true };
    } catch (error) {
      const err = /** @type {{ message?: string }} */ (error);
      const reason = error instanceof AuthError ? toHttpError(error).message : String(err?.message ?? error);
      throw new KernelError(
        'headless_admin_invalid',
        `The administrator from ${names[0]} and ${names[1]} was not created: ${reason}`,
        2,
      );
    }
  }

  // Issues the token before the server listens; the line with the token is printed once, after the address is known.
  async function prepare() {
    if (stage.current() !== 'setup') {
      await store.run('DELETE FROM setup_token');
      return { announce: () => false };
    }
    const token = await issueSetupToken(store, { now: clock() });
    return {
      announce(url) {
        logger.info('setup_required', {
          setup_url: url,
          setup_token: reveal(token),
          note: 'Shown once. It is needed to create the first administrator.',
        });
        return true;
      },
    };
  }

  return Object.freeze({ isOpen, complete, applyHeadless, prepare });
}
