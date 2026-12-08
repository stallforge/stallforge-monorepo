// Plan and apply a login-provider swap: confirmation, local-admin guard, epoch bump, audit.
import { nowIso } from '../store/normalize.mjs';
import { AuthError } from './errors.mjs';
import { LOGIN_PROVIDER_LOCAL_ONLY_SETTING, LOGIN_PROVIDER_SETTING } from './provider-setting.mjs';

export const SWAP_WARNING_KEYS = Object.freeze([
  'auth.login_provider.swap.sessions_end',
  'auth.login_provider.swap.unlinked_members',
  'auth.login_provider.swap.confirm',
]);

async function readActive(settings, reader) {
  const value = await settings.get(reader, { ...LOGIN_PROVIDER_SETTING });
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

async function readLocalOnly(settings, reader) {
  const value = await settings.get(reader, { ...LOGIN_PROVIDER_LOCAL_ONLY_SETTING });
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
}

async function countOpenSessions(reader, clock) {
  const row = await reader.get(`SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > ?`, [
    nowIso(clock()),
  ]);
  return Number(row?.n ?? 0);
}

async function countIdentities(reader) {
  const row = await reader.get(`SELECT COUNT(*) AS n FROM identities WHERE status = 'active'`);
  return Number(row?.n ?? 0);
}

/**
 * Bump every identity epoch and revoke every open session in one transaction.
 */
export async function bumpAllEpochs(tx, { clock = () => new Date() } = {}) {
  const now = nowIso(clock());
  await tx.run('UPDATE identities SET auth_epoch = auth_epoch + 1, updated_at = ?', [now]);
  await tx.run('UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL', [now]);
}

export function createProviderSwitch({
  store,
  settings,
  audit,
  identityLinks,
  clock = () => new Date(),
  authorize = null,
  listEligible = async () => [],
}) {
  async function localAdminsWithSecurity(localOnlyEmails) {
    if (localOnlyEmails.length === 0) return [];
    const able = [];
    for (const email of localOnlyEmails) {
      const row = await store.get(
        `SELECT id, email, status FROM identities WHERE email_normalized = lower(?) AND status = 'active'`,
        [email],
      );
      // email_normalized is already lowercased via normalizeEmail; fall back to case-insensitive match.
      const identity =
        row ??
        (await store.get(
          `SELECT id, email, status FROM identities WHERE lower(email) = lower(?) AND status = 'active'`,
          [email],
        ));
      if (identity === null) continue;
      if (authorize === null) {
        able.push(identity);
        continue;
      }
      const ok = await authorize({ type: 'staff', id: identity.id }, 'security:write', {});
      if (ok) able.push(identity);
    }
    return able;
  }

  async function planSwitch({ provider }) {
    const current = await readActive(settings, store);
    const next = provider === undefined ? null : provider;
    if (next !== null && (typeof next !== 'string' || next === '')) {
      throw new AuthError('auth_bad_input', 'provider must be a plugin name or null.');
    }
    const eligible = await listEligible();
    if (next !== null && !eligible.includes(next)) {
      throw new AuthError('auth_bad_input', `provider ${next} is not an eligible login provider.`);
    }
    const sessionsEnd = await countOpenSessions(store, clock);
    const total = await countIdentities(store);
    const linked = await identityLinks.countLinked(store);
    const unlinked = Math.max(0, total - linked);
    const localOnly = await readLocalOnly(settings, store);
    const localAdmins = next === null ? [] : await localAdminsWithSecurity(localOnly);
    const noLocalAdmin = next !== null && localAdmins.length === 0;
    return Object.freeze({
      current,
      next,
      sessions_end: sessionsEnd,
      linked_members: linked,
      unlinked_members: unlinked,
      local_only: localOnly,
      local_admins: localAdmins.map((row) => ({ id: row.id, email: row.email })),
      no_local_admin: noLocalAdmin,
      warning_keys: [...SWAP_WARNING_KEYS],
      eligible,
    });
  }

  async function applySwitch({ provider, confirm, actor, requestId }) {
    if (confirm !== true) {
      const plan = await planSwitch({ provider });
      throw new AuthError(
        'auth_confirmation_required',
        'Confirm the login provider change. Every open session will end.',
        {
          reason: 'confirmation_required',
          warning: plan,
        },
      );
    }
    const plan = await planSwitch({ provider });
    if (plan.no_local_admin) {
      throw new AuthError(
        'auth_no_local_admin',
        'The local-only list must include at least one member with security:write before this provider can be active.',
        { reason: 'no_local_admin' },
      );
    }
    if (plan.current === plan.next) {
      return { ...plan, changed: false, cannot_sign_in: [] };
    }
    await store.transaction(async (tx) => {
      await settings.set(tx, {
        ...LOGIN_PROVIDER_SETTING,
        value: plan.next ?? '',
        actor: actor ?? { type: 'system' },
        requestId,
      });
      await bumpAllEpochs(tx, { clock });
      await audit.record(tx, {
        actor: actor ?? { type: 'system' },
        action: 'auth.provider.changed',
        target: 'core/auth.login_provider',
        details: { old: plan.current, new: plan.next, sessions_ended: plan.sessions_end },
        requestId,
      });
    });
    // Members without a link cannot sign in under an external provider.
    const cannotSignIn =
      plan.next === null
        ? []
        : (
            await store.all(
              `SELECT i.id, i.email FROM identities i
               WHERE i.status = 'active'
                 AND NOT EXISTS (
                   SELECT 1 FROM identity_links l
                   WHERE l.identity_id = i.id AND l.provider = ?
                 )
               ORDER BY i.email`,
              [plan.next],
            )
          ).map((row) => ({ id: row.id, email: row.email }));
    return Object.freeze({ ...plan, changed: true, cannot_sign_in: cannotSignIn });
  }

  /** When the active provider plugin is disabled, clear the setting and end sessions. */
  async function onProviderDisabled(pluginName, { actor, requestId } = {}) {
    const current = await readActive(settings, store);
    if (current === null || current !== pluginName) return { cleared: false };
    await store.transaction(async (tx) => {
      await settings.set(tx, {
        ...LOGIN_PROVIDER_SETTING,
        value: '',
        actor: actor ?? { type: 'system' },
        requestId,
      });
      await bumpAllEpochs(tx, { clock });
      await audit.record(tx, {
        actor: actor ?? { type: 'system' },
        action: 'auth.provider.changed',
        target: 'core/auth.login_provider',
        details: { old: current, new: null, reason: 'provider_disabled' },
        requestId,
      });
    });
    return { cleared: true, old: current };
  }

  async function status() {
    const current = await readActive(settings, store);
    const eligible = await listEligible();
    const total = await countIdentities(store);
    const linked = await identityLinks.countLinked(store);
    return Object.freeze({
      active: current,
      eligible,
      linked_members: linked,
      unlinked_members: Math.max(0, total - linked),
      warning_keys: [...SWAP_WARNING_KEYS],
      local_only: await readLocalOnly(settings, store),
    });
  }

  return Object.freeze({ planSwitch, applySwitch, onProviderDisabled, status, bumpAllEpochs });
}
