import assert from 'node:assert/strict';
import test from 'node:test';
import { METHODS } from '../src/facade.mjs';
import { loadPlugin } from '../src/loader.mjs';
import { SDK_SURFACE } from '../src/surface.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const invoice = {
  name: 'invoice',
  prefix: 'INV-',
  include_year: true,
  pad_width: 6,
  start: 1,
  scope_level: 'store',
};
const shared = { ...invoice, name: 'shared', prefix: 'S-', include_year: false, scope_level: 'tenant' };
const doc = (id, series = 'invoice') => ({ series, document_type: 'order', document_id: id });

async function open({ capabilities = ['numbers:use'], numberSeries = [invoice, shared], now } = {}) {
  const fixture = createFixture({ numberSeries, ...(now ? { now } : {}) });
  const dir = makePluginDir({ manifest: baseManifest({ name: 'billing', capabilities }) });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return { ...fixture, sdk: loaded.plugin.sdk };
}

test('METHODS and the surface list both name numbers.allocate and numbers.void with numbers:use', () => {
  assert.equal(METHODS['numbers.allocate'], 'numbers:use');
  assert.equal(METHODS['numbers.void'], 'numbers:use');
  const ids = SDK_SURFACE.map((item) => item.id);
  assert.ok(ids.includes('sdk:numbers.allocate'));
  assert.ok(ids.includes('sdk:numbers.void'));
});

test('allocate and void work over the loopback transport and follow the contract reference shapes', async () => {
  const { sdk } = await open({ now: () => new Date('2026-06-15T12:00:00Z') });
  assert.deepEqual(Object.keys(sdk.numbers).sort(), ['allocate', 'void']);
  const first = await sdk.numbers.allocate(doc('o1'));
  assert.deepEqual([first.series, first.number, first.value, first.created], ['invoice', 'INV-2026-000001', 1, true]);
  assert.equal(first.issued_at, '2026-06-15T12:00:00.000Z');
  const again = await sdk.numbers.allocate(doc('o1'));
  assert.deepEqual([again.number, again.created], [first.number, false]);
  assert.equal((await sdk.numbers.allocate(doc('o2'))).number, 'INV-2026-000002');
  const voided = await sdk.numbers.void({ series: 'invoice', number: first.number, reason: 'issued in error' });
  assert.deepEqual(voided, { voided: true, voided_at: '2026-06-15T12:00:00.000Z' });
  await assert.rejects(
    () => sdk.numbers.void({ series: 'invoice', number: first.number, reason: 'again' }),
    (error) => error.code === 'conflict',
  );
  const fresh = await sdk.numbers.allocate(doc('o1'));
  assert.notEqual(fresh.number, first.number);
  assert.equal(fresh.created, true);
});

test('errors keep their codes: unknown series, unknown number, bad input', async () => {
  const { sdk } = await open();
  await assert.rejects(
    () => sdk.numbers.allocate(doc('o1', 'nope')),
    (error) => error.code === 'not_found',
  );
  await assert.rejects(
    () => sdk.numbers.void({ series: 'invoice', number: 'INV-1', reason: 'r' }),
    (error) => error.code === 'not_found',
  );
  await assert.rejects(
    () => sdk.numbers.allocate({ series: 'invoice', document_type: '', document_id: 'a' }),
    (error) => error.code === 'bad_input',
  );
  await assert.rejects(
    () => sdk.numbers.void({ series: 'invoice', number: 'x', reason: '' }),
    (error) => error.code === 'bad_input',
  );
});

test('series are scoped per tenant and store: store level apart, tenant level shared inside one tenant', async () => {
  const { sdk, host } = await open();
  host.setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal((await sdk.numbers.allocate(doc('o1'))).value, 1);
  assert.equal((await sdk.numbers.allocate(doc('o1', 'shared'))).number, 'S-000001');
  host.setScope({ tenant: 'tenant-a', store: 'store-b' });
  assert.equal((await sdk.numbers.allocate(doc('o1'))).value, 1);
  assert.equal((await sdk.numbers.allocate(doc('o2', 'shared'))).number, 'S-000002');
  host.setScope({ tenant: 'tenant-b', store: 'store-a' });
  assert.equal((await sdk.numbers.allocate(doc('o1'))).value, 1);
  assert.equal((await sdk.numbers.allocate(doc('o1', 'shared'))).number, 'S-000001');
  host.setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal((await sdk.numbers.allocate(doc('o2'))).value, 2);
});

test('without numbers:use both calls are denied and the denial is audited', async () => {
  const { sdk, host } = await open({ capabilities: ['audit:write'] });
  await assert.rejects(
    () => sdk.numbers.allocate(doc('o1')),
    (error) => error.code === 'capability_denied' && error.details.capability === 'numbers:use',
  );
  await assert.rejects(
    () => sdk.numbers.void({ series: 'invoice', number: 'x', reason: 'r' }),
    (error) => error.code === 'capability_denied',
  );
  assert.equal(host.audit.filter((entry) => entry.action === 'capability_denied').length, 2);
  await assert.rejects(
    () => host.invoke('billing', 'numbers.allocate', [doc('o1')]),
    (error) => error.code === 'capability_denied',
  );
});

test('the host takes one object argument and a host with no series answers not_found', async () => {
  const { host } = await open();
  await assert.rejects(
    () => host.invoke('billing', 'numbers.allocate', [doc('o1'), 'extra']),
    (error) => error.code === 'bad_input',
  );
  const bare = await open({ numberSeries: [] });
  await assert.rejects(
    () => bare.sdk.numbers.allocate(doc('o1')),
    (error) => error.code === 'not_found',
  );
});

test('the manifest accepts numbers:use and a plugin that declares it loads', async () => {
  const fixture = createFixture();
  const dir = makePluginDir({ manifest: baseManifest({ name: 'billing', capabilities: ['numbers:use'] }) });
  assert.equal((await loadPlugin({ dir, ...fixture })).state, 'active');
  const bad = makePluginDir({ manifest: baseManifest({ name: 'billing2', capabilities: ['numbers:all'] }) });
  assert.equal((await loadPlugin({ dir: bad, ...createFixture() })).state, 'refused');
});
