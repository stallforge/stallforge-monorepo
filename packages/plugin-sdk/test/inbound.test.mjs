import assert from 'node:assert/strict';
import test from 'node:test';
import { METHODS } from '../src/facade.mjs';
import { loadPlugin } from '../src/loader.mjs';
import { scan } from '../src/scan.mjs';
import { SDK_SURFACE } from '../src/surface.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

async function open({ name = 'pay', capabilities = ['inbound:use'], fixture = createFixture() } = {}) {
  const dir = makePluginDir({ manifest: baseManifest({ name, capabilities }) });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return { ...fixture, sdk: loaded.plugin.sdk };
}

test('METHODS maps inbound.once to inbound:use and the surface lists it', () => {
  assert.equal(METHODS['inbound.once'], 'inbound:use');
  assert.ok(SDK_SURFACE.map((item) => item.id).includes('sdk:inbound.once'));
});

test('once claims an event a single time over the loopback transport', async () => {
  const { sdk } = await open();
  assert.deepEqual(Object.keys(sdk.inbound), ['once']);
  assert.deepEqual(await sdk.inbound.once({ event_id: 'evt_1' }), { first: true });
  assert.deepEqual(await sdk.inbound.once({ event_id: 'evt_1' }), { first: false });
  assert.deepEqual(await sdk.inbound.once({ event_id: 'evt_2' }), { first: true });
});

test('plugins and stores do not collide in the fake host', async () => {
  const fixture = createFixture();
  const a = await open({ name: 'pay-a', fixture });
  const b = await open({ name: 'pay-b', fixture });
  assert.deepEqual(await a.sdk.inbound.once({ event_id: 'e' }), { first: true });
  assert.deepEqual(await b.sdk.inbound.once({ event_id: 'e' }), { first: true });
  assert.deepEqual(await a.sdk.inbound.once({ event_id: 'e' }), { first: false });
  fixture.host.setScope({ tenant: 'tenant-test', store: 'store-two' });
  assert.deepEqual(await a.sdk.inbound.once({ event_id: 'e' }), { first: true });
  fixture.host.setScope({ tenant: 'tenant-two', store: 'store-test' });
  assert.deepEqual(await a.sdk.inbound.once({ event_id: 'e' }), { first: true });
});

test('bad ids and bad shapes are bad_input in the fake host', async () => {
  const { sdk, host } = await open();
  for (const id of ['', 'x'.repeat(201), 5, null, {}]) {
    await assert.rejects(
      () => sdk.inbound.once({ event_id: id }),
      (error) => error.code === 'bad_input',
      JSON.stringify(id),
    );
  }
  assert.deepEqual(await sdk.inbound.once({ event_id: 'x'.repeat(200) }), { first: true });
  await assert.rejects(
    () => sdk.inbound.once(),
    (error) => error.code === 'bad_input',
  );
  await assert.rejects(
    () => sdk.inbound.once({ event_id: 'e', source: 'other' }),
    (error) => error.code === 'bad_input',
  );
  await assert.rejects(
    () => host.invoke('pay', 'inbound.once', [{ event_id: 'e' }, {}]),
    (error) => error.code === 'bad_input',
  );
});

test('20 parallel first claims give exactly one winner in the fake host', async () => {
  const { sdk } = await open();
  const got = await Promise.all(Array.from({ length: 20 }, () => sdk.inbound.once({ event_id: 'race' })));
  assert.equal(got.filter((r) => r.first).length, 1);
});

test('without inbound:use the call is denied in the facade and the fake host, and audited', async () => {
  const { sdk, host } = await open({ capabilities: ['audit:write'] });
  await assert.rejects(
    () => sdk.inbound.once({ event_id: 'e' }),
    (error) => error.code === 'capability_denied' && error.details.capability === 'inbound:use',
  );
  await assert.rejects(
    () => host.invoke('pay', 'inbound.once', [{ event_id: 'e' }]),
    (error) => error.code === 'capability_denied' && error.details.capability === 'inbound:use',
  );
  assert.equal(host.audit.filter((entry) => entry.action === 'capability_denied').length, 2);
});

test('the scanner demands inbound:use for sdk.inbound.once and accepts it when declared', () => {
  const source = 'export default { async activate(ctx) { await ctx.sdk.inbound.once({ event_id: "e" }); } };';
  const missing = scan(source, { capabilities: [] });
  assert.deepEqual(
    missing.errors.map((finding) => finding.rule),
    ['undeclared-capability'],
  );
  const declared = scan(source, { capabilities: ['inbound:use'] });
  assert.deepEqual(declared.errors, []);
  assert.deepEqual(declared.warnings, []);
  assert.deepEqual(declared.used_capabilities, ['inbound:use']);
});
