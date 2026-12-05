// Real SQLite file, real audit writer, real resolver. Nothing is mocked. Builders grow with the tasks: makeCore needs only the
// resolver, cache and authorizer; makeParts adds the services; makeRbac uses the finished assembly (imports load on demand).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit } from '../../src/audit/audit.mjs';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { createAuthorizer } from '../../src/rbac/authorize.mjs';
import { scopeKeyOf } from '../../src/rbac/policy.mjs';
import { createResolver } from '../../src/rbac/resolver.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newId, nowIso } from '../../src/store/normalize.mjs';

export const SYSTEM = { type: 'system' };

export function makeClock(start = Date.parse('2030-01-01T00:00:00.000Z')) {
  let current = start;
  return {
    now: () => current,
    date: () => new Date(current),
    advance: (ms) => {
      current += ms;
    },
  };
}

export async function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-test-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  return {
    dir,
    store,
    audit,
    async close() {
      await audit.close();
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function makeCore({ cache, ttlSeconds = 300 } = {}) {
  const base = await makeStore();
  const memory = cache ?? createMemoryCache();
  const resolver = createResolver({ store: base.store, cache: memory, ttlSeconds });
  const { authorize, withPermissions } = createAuthorizer({ resolver });
  return { ...base, cache: memory, resolver, authorize, withPermissions, tx: (fn) => base.store.transaction(fn) };
}

// Rows written by hand so the first tests do not depend on the service modules.
export async function seedRows(t, { type = 'staff', policies, tenantId = null, storeId = null, status = 'active' }) {
  const actorId = newId();
  const roleId = newId();
  const now = nowIso(new Date());
  await t.tx(async (tx) => {
    await tx.run(
      'INSERT INTO actors (id, actor_type, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [actorId, type, 'Seed', status, now, now],
    );
    await tx.run(
      'INSERT INTO roles (id, name, description, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [roleId, `role-${roleId.slice(-8)}`, '', 0, now, now],
    );
    for (const policy of policies)
      await tx.run('INSERT INTO role_policies (role_id, policy) VALUES (?, ?)', [roleId, policy]);
    await tx.run(
      'INSERT INTO assignments (id, actor_id, role_id, scope_key, tenant_id, store_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [newId(), actorId, roleId, scopeKeyOf(tenantId, storeId), tenantId, storeId, now, null],
    );
    await t.resolver.bump(tx);
  });
  return { actor: { id: actorId, type }, actorId, roleId };
}

export async function makeParts(options) {
  const t = await makeCore(options);
  const [{ createRoles }, { createActors }, { createPolicies }] = await Promise.all([
    import('../../src/rbac/roles.mjs'),
    import('../../src/rbac/actors.mjs'),
    import('../../src/rbac/policies.mjs'),
  ]);
  const roles = createRoles({ audit: t.audit, bump: t.resolver.bump });
  const actors = createActors({ audit: t.audit, bump: t.resolver.bump });
  const policies = createPolicies({ audit: t.audit });
  const { superuserRoleId } = await t.tx((tx) => policies.seedCore(tx));
  return { ...t, roles, actors, policies, superuserRoleId };
}

export async function makeRbac(options = {}) {
  const base = await makeStore();
  const { createRbac } = await import('../../src/rbac/index.mjs');
  const rbac = createRbac({ store: base.store, audit: base.audit, ...options });
  const { superuserRoleId } = await rbac.tx((tx) => rbac.seedCore(tx));
  return {
    ...base,
    rbac,
    tx: rbac.tx,
    superuserRoleId,
    async close() {
      await rbac.close();
      await base.close();
    },
  };
}

// A staff actor holding the superuser role. `t` needs { tx, actors, superuserRoleId } (makeParts) or an `rbac` (makeRbac).
export async function addSuperuser(t, name = 'Root') {
  const actors = t.actors ?? t.rbac.actors;
  return t.tx(async (tx) => {
    const created = await actors.create(tx, { type: 'staff', displayName: name, actor: SYSTEM });
    await actors.assign(tx, { actorId: created.id, roleId: t.superuserRoleId, actor: SYSTEM });
    return created;
  });
}
