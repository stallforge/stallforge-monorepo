import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { PLATFORM_SCOPE, TenancyError } from './scope.mjs';

export const TENANCY_MODE_KEY = 'tenancy.mode';
const OWNER = 'core';
const PLATFORM = { tenantId: null, storeId: null };

function notAvailable(message) {
  const error = new TenancyError('precondition_failed', message, { reason: 'not_available' });
  error.code = 'precondition_failed';
  return error;
}

/**
 * @param {{
 *   store: any,
 *   settings: { get: Function, set: Function },
 *   audit?: { record: Function } | null,
 *   env?: NodeJS.ProcessEnv,
 *   unlockForTests?: boolean,
 *   newId?: () => string,
 *   now?: () => Date,
 * }} options
 */
export function createTenancy({
  store,
  settings,
  audit = /** @type {{ record: Function } | null } */ (null),
  env = process.env,
  unlockForTests = false,
  newId = defaultNewId,
  now = () => new Date(),
}) {
  if (unlockForTests && env.NODE_ENV !== 'test') throw notAvailable('tenancy unlock is only available in tests');

  async function readMode(reader = store) {
    const value = await settings.get(reader, { owner: OWNER, key: TENANCY_MODE_KEY, scope: PLATFORM });
    return value === undefined ? 1 : Number(value);
  }

  async function assertModeAllows(tx, need) {
    const current = await readMode(tx);
    if (current >= need) return;
    if (!unlockForTests) throw notAvailable(`tenancy mode ${current} cannot provision more than one tenant or store`);
  }

  return Object.freeze({
    mode: () => readMode(),
    async setMode(mode, { actor }) {
      if (![1, 2, 3, 4].includes(mode)) throw new TenancyError('bad_mode', `tenancy mode ${mode} is not known`);
      if (mode !== 1 && !unlockForTests) throw notAvailable(`tenancy mode ${mode} is not available`);
      await store.transaction(async (tx) => {
        await settings.set(tx, {
          owner: OWNER,
          key: TENANCY_MODE_KEY,
          value: mode,
          scope: PLATFORM,
          actor,
        });
        if (audit)
          await audit.record(tx, {
            actor,
            action: 'tenancy.mode.set',
            outcome: 'success',
            details: { mode },
            scope: PLATFORM_SCOPE.tenant === 'platform' ? undefined : undefined,
          });
      });
    },
    async provisionTenant(tx, { name, actor }) {
      await assertModeAllows(tx, 2);
      const id = newId();
      const at = nowIso(now());
      await tx.run('INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?)', [
        id,
        name,
        'active',
        null,
        at,
      ]);
      if (audit)
        await audit.record(tx, {
          actor,
          action: 'tenancy.tenant.create',
          target: id,
          outcome: 'success',
          details: { name },
        });
      return { id };
    },
    async provisionStore(tx, { tenantId, name, actor }) {
      await assertModeAllows(tx, 2);
      const id = newId();
      const at = nowIso(now());
      await tx.run(
        'INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, tenantId, name, 'active', null, at],
      );
      if (audit)
        await audit.record(tx, {
          actor,
          action: 'tenancy.store.create',
          target: id,
          outcome: 'success',
          details: { tenantId, name },
          scope: { tenantId, storeId: id },
        });
      return { id };
    },
  });
}
