import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import {
  assertTimeZone,
  createScopeResolver,
  ensureDefaultScope,
  listScopes,
  TIME_ZONE_KEY,
} from '../../src/tenancy/default-scope.mjs';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import { openSlot, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

async function sqliteEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenancy-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, settings, actor: { type: 'system', id: 'test' } };
}

test('ensureDefaultScope creates once and records the time zone', async (t) => {
  const env = await sqliteEnv(t);
  assert.throws(
    () => assertTimeZone('Not/AZone'),
    (e) => e.code === 'bad_time_zone',
  );
  const first = await ensureDefaultScope(env.store, { settings: env.settings, actor: env.actor, timeZone: 'UTC' });
  assert.equal(first.created, true);
  const second = await ensureDefaultScope(env.store, { settings: env.settings, actor: env.actor, timeZone: 'UTC' });
  assert.equal(second.created, false);
  assert.equal(second.tenant, first.tenant);
  assert.equal(second.store, first.store);
  const zone = await env.settings.get(env.store, {
    owner: 'core',
    key: TIME_ZONE_KEY,
    scope: { tenantId: first.tenant, storeId: first.store },
  });
  assert.equal(zone, 'UTC');
});

test('createScopeResolver and listScopes', async (t) => {
  const env = await sqliteEnv(t);
  const resolver = createScopeResolver({ store: env.store });
  assert.deepEqual(resolver.current(), PLATFORM_SCOPE);
  await ensureDefaultScope(env.store, { settings: env.settings, actor: env.actor });
  await resolver.refresh();
  const current = resolver.current();
  assert.notEqual(current.tenant, 'platform');
  assert.deepEqual(resolver.supplier()('any'), current);
  const listed = await listScopes(env.store);
  assert.deepEqual(listed[0], PLATFORM_SCOPE);
  assert.equal(listed.length, 2);
  await env.store.run('UPDATE stores SET status = ?', ['suspended']);
  assert.deepEqual(await listScopes(env.store), [PLATFORM_SCOPE]);
});

test('createScopeResolver.run binds a store for the async chain only', async (t) => {
  const env = await sqliteEnv(t);
  const resolver = createScopeResolver({ store: env.store });
  await ensureDefaultScope(env.store, { settings: env.settings, actor: env.actor });
  await resolver.refresh();
  const defaults = resolver.current();
  const other = { tenant: defaults.tenant, store: 'store_other' };
  const seen = await resolver.run(other, async () => {
    await Promise.resolve();
    return resolver.current();
  });
  assert.deepEqual(seen, other);
  assert.deepEqual(resolver.current(), defaults);
});

test('two concurrent ensureDefaultScope calls create one default of each', { skip: skipPg }, async (t) => {
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const { store } = await prepareProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection: database.connection,
  });
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  t.after(async () => {
    await store.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await cleaner.call('query', {
        connection: {
          runtime_url: process.env.PG_TEST_URL,
          owner_url: process.env.PG_TEST_URL,
          pooled: false,
          tls_mode: 'plain-local',
        },
        role: 'owner',
        sql: `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`,
        params: [],
        mode: 'run',
      });
    } finally {
      await cleaner.close();
    }
  });
  const actor = { type: 'system', id: 'race' };
  const results = await Promise.all([
    ensureDefaultScope(store, { settings, actor }),
    ensureDefaultScope(store, { settings, actor }),
  ]);
  assert.equal(new Set(results.map((r) => r.tenant)).size, 1);
  assert.equal(new Set(results.map((r) => r.store)).size, 1);
  assert.equal(await store.get('SELECT COUNT(*) AS n FROM tenants').then((r) => Number(r.n)), 1);
  assert.equal(await store.get('SELECT COUNT(*) AS n FROM stores').then((r) => Number(r.n)), 1);
});
