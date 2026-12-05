import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

const MANIFEST = {
  name: 'pay',
  capabilities: ['settings:read'],
  settings: [
    { key: 'mode', type: 'enum', values: ['test', 'live'], default: 'test' },
    { key: 'api_secret', type: 'secret', label: 'API secret' },
    { key: 'label', type: 'string' },
  ],
};

async function makeHost(t, { scope } = {}) {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  /** @type {{ tenant: string | null, store: string | null }} */
  let current = scope ?? { tenant: 'tenant-a', store: 'store-a' };
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: (name) => (name === 'pay' ? MANIFEST : null),
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    scope: () => ({ ...current }),
  });
  t.after(() => host.close());
  return {
    host,
    store,
    settings,
    setScope: (next) => {
      current = next;
    },
  };
}

test('a store-scoped setting is visible only in that store', async (t) => {
  const { host, setScope } = await makeHost(t);
  await host.setSetting('pay', 'mode', 'live', { type: 'system' }, { tenantId: 'tenant-a', storeId: 'store-a' });

  setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'live');

  setScope({ tenant: 'tenant-a', store: 'store-b' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'test');
});

test('reads fall back from store to tenant to platform to the manifest default', async (t) => {
  const { host, setScope } = await makeHost(t);

  setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'test');

  await host.setSetting('pay', 'mode', 'live', { type: 'system' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'live');

  await host.setSetting('pay', 'mode', 'test', { type: 'system' }, { tenantId: 'tenant-a' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'test');

  await host.setSetting('pay', 'mode', 'live', { type: 'system' }, { tenantId: 'tenant-a', storeId: 'store-a' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'live');

  setScope({ tenant: 'tenant-a', store: 'store-b' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'test');

  setScope({ tenant: 'tenant-b', store: 'store-x' });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'live');
});

test('a secret setting is refused at every scope', async (t) => {
  const { host, store, settings, setScope } = await makeHost(t);
  await store.transaction((tx) =>
    settings.set(tx, {
      owner: 'pay',
      key: 'label',
      value: 'x',
      scope: { tenantId: 'tenant-a', storeId: 'store-a' },
      actor: { type: 'system' },
    }),
  );
  setScope({ tenant: 'tenant-a', store: 'store-a' });
  await assert.rejects(
    () => host.invoke('pay', 'settings.get', ['api_secret']),
    (error) => error.code === 'secret_not_readable',
  );
  setScope({ tenant: null, store: null });
  await assert.rejects(
    () => host.invoke('pay', 'settings.get', ['api_secret']),
    (error) => error.code === 'secret_not_readable',
  );
});

test('setSetting writes at the given scope and defaults to platform', async (t) => {
  const { host, store, settings, setScope } = await makeHost(t);
  await host.setSetting('pay', 'label', 'platform-label');
  assert.equal(await settings.get(store, { owner: 'pay', key: 'label' }), 'platform-label');

  await host.setSetting(
    'pay',
    'label',
    'store-label',
    { type: 'staff', id: 'u1' },
    {
      tenantId: 'tenant-a',
      storeId: 'store-a',
    },
  );
  assert.equal(
    await settings.get(store, { owner: 'pay', key: 'label', scope: { tenantId: 'tenant-a', storeId: 'store-a' } }),
    'store-label',
  );
  assert.equal(await settings.get(store, { owner: 'pay', key: 'label' }), 'platform-label');

  setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal(await host.invoke('pay', 'settings.get', ['label']), 'store-label');

  await assert.rejects(
    () => host.setSetting('pay', 'mode', 'nope'),
    (error) => error.code === 'bad_input',
  );
});
