import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createInboundArea } from '../../src/host/inbound.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { createInboundEvents } from '../../src/idempotency/inbound.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore, openStores } from '../idempotency/helpers.mjs';

function areaFor(store, scopeRef) {
  const inbound = createInboundEvents({ store, scope: () => scopeRef.current });
  return { area: createInboundArea({ inbound }), inbound };
}
const once = (area, plugin, event_id) => area.call(plugin, 'once', [{ event_id }]);

test('the first claim wins and later claims lose', async (t) => {
  for (const { name, store } of await openStores(t)) {
    const { area } = areaFor(store, { current: { tenant: 't1', store: 's1' } });
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: true }, name);
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: false }, name);
    assert.deepEqual(await once(area, 'pay', 'evt_2'), { first: true }, name);
  }
});

test('two plugins using one event id do not collide', async (t) => {
  for (const { name, store } of await openStores(t)) {
    const { area } = areaFor(store, { current: { tenant: 't1', store: 's1' } });
    assert.deepEqual(await once(area, 'pay-a', 'evt_1'), { first: true }, name);
    assert.deepEqual(await once(area, 'pay-b', 'evt_1'), { first: true }, name);
    assert.deepEqual(await once(area, 'pay-a', 'evt_1'), { first: false }, name);
  }
});

test('two stores using one event id do not collide', async (t) => {
  for (const { name, store } of await openStores(t)) {
    const scopeRef = { current: { tenant: 't1', store: 's1' } };
    const { area } = areaFor(store, scopeRef);
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: true }, name);
    scopeRef.current = { tenant: 't1', store: 's2' };
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: true }, name);
    scopeRef.current = { tenant: 't2', store: 's1' };
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: true }, name);
    scopeRef.current = { tenant: 't1', store: 's1' };
    assert.deepEqual(await once(area, 'pay', 'evt_1'), { first: false }, name);
  }
});

test('the source is always plugin:<caller>, so input cannot name another source', async (t) => {
  const store = await openSqliteStore(t);
  const { area, inbound } = areaFor(store, { current: { tenant: 't1', store: 's1' } });
  await once(area, 'pay', 'evt_1');
  const rows = await store.all('SELECT source, event_id FROM inbound_events', []);
  assert.deepEqual(rows, [{ source: 'plugin:pay', event_id: 'evt_1' }]);
  // A core claim under the bare name and a claim by another plugin are still free.
  assert.deepEqual(await inbound.once('pay', 'evt_1'), { first: true });
  assert.deepEqual(await once(area, 'other', 'evt_1'), { first: true });
  await assert.rejects(() => area.call('pay', 'once', [{ event_id: 'e', source: 'other' }]), { code: 'bad_input' });
});

test('bad event ids and bad shapes are bad_input, other methods do not exist', async (t) => {
  const store = await openSqliteStore(t);
  const { area } = areaFor(store, { current: { tenant: 't1', store: 's1' } });
  for (const id of ['', 'x'.repeat(201), 5, null, undefined, {}, ['a']]) {
    await assert.rejects(() => once(area, 'pay', id), { code: 'bad_input' }, JSON.stringify(id));
  }
  assert.deepEqual(await once(area, 'pay', 'x'.repeat(200)), { first: true });
  for (const args of [[], [null], ['evt'], [[]], [{}], [{ event_id: 'e' }, {}]]) {
    await assert.rejects(() => area.call('pay', 'once', args), { code: 'bad_input' }, JSON.stringify(args));
  }
  await assert.rejects(() => area.call('pay', 'purge', [{ event_id: 'e' }]), { code: 'unknown_method' });
});

test('20 parallel first claims give exactly one winner', async (t) => {
  for (const { name, store } of await openStores(t)) {
    const { area } = areaFor(store, { current: { tenant: 't1', store: 's1' } });
    const got = await Promise.all(Array.from({ length: 20 }, () => once(area, 'pay', 'race')));
    assert.equal(got.filter((r) => r.first).length, 1, name);
    assert.equal(got.length, 20, name);
  }
});

test('the real host routes inbound.once and refuses a plugin without inbound:use', async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const scope = { tenant: 't1', store: 's1' };
  const inbound = createInboundEvents({ store, scope: () => scope });
  const hostWith = (capabilities) =>
    createHostAreas({
      store,
      audit,
      vault: { get: async () => null },
      settings,
      backend,
      loader: {
        call: async () => null,
        manifestOf: () => ({ capabilities }),
        isActive: () => true,
        claimants: () => [],
      },
      log: silentLogger,
      scope: () => scope,
      areas: { inbound: createInboundArea({ inbound }) },
    });
  const allowed = hostWith(['inbound:use']);
  assert.deepEqual(await allowed.invoke('pay', 'inbound.once', [{ event_id: 'evt_1' }]), { first: true });
  assert.deepEqual(await allowed.invoke('pay', 'inbound.once', [{ event_id: 'evt_1' }]), { first: false });
  allowed.close();
  const denied = hostWith(['numbers:use']);
  await assert.rejects(
    () => denied.invoke('pay', 'inbound.once', [{ event_id: 'evt_2' }]),
    (error) => error.code === 'capability_denied' && error.details?.capability === 'inbound:use',
  );
  denied.close();
  const rows = await store.all('SELECT event_id FROM inbound_events', []);
  assert.deepEqual(rows, [{ event_id: 'evt_1' }]);
});
