import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from './world.mjs';

const extra = (capabilities = ['events:subscribe']) => ({
  name: 'extra',
  manifest: { type: 'example', capabilities, events: { subscribes: ['ping'] } },
  source: pluginSource('extra'),
});
const approve = (h, token, name, body) => h.call('POST', `/api/plugins/${name}/approve`, { token, body });

test('an unapproved plugin waits, the operator sees what it asks for, a wrong confirmation is refused and audited, the right one is recorded and the plugin starts at the next boot', async (t) => {
  const h = await bootMixed(t, { data: [extra()] });
  const admin = await adminSession(h);
  const core = h.kernel.loader.core;
  assert.equal(core.get('extra').state, 'awaiting_approval');
  const shown = await (await h.call('GET', '/api/plugins/extra/approval', { token: admin.token })).json();
  assert.deepEqual(
    [shown.capabilities, shown.network_domains, shown.approved, shown.state, shown.trust],
    [['events:subscribe'], [], false, 'awaiting_approval', 'reviewed'],
  );
  const wrong = await approve(h, admin.token, 'extra', { capabilities: [] });
  assert.equal(wrong.status, 412);
  assert.deepEqual((await wrong.json()).error.details.capabilities, ['events:subscribe']);
  const denied = (await entries(h.kernel.audit, 'plugin.approve')).filter((e) => e.outcome === 'denied');
  assert.deepEqual([denied.length, denied[0].details.reason], [1, 'capabilities_mismatch']);
  assert.equal(await core.registry.approvalFor('extra', '1.0.0', shown.capabilities_hash), null);
  assert.equal((await approve(h, admin.token, 'extra', {})).status, 400);
  assert.equal((await approve(h, undefined, 'extra', { capabilities: ['events:subscribe'] })).status, 401);
  assert.equal((await approve(h, admin.token, 'nobody', { capabilities: [] })).status, 404);
  const ok = await approve(h, admin.token, 'extra', { capabilities: ['events:subscribe'] });
  assert.equal(ok.status, 200);
  const done = await ok.json();
  assert.deepEqual(
    [done.created, done.restart_required, done.suite_passed, done.replaced_slots],
    [true, true, false, []],
  );
  const [row] = (await entries(h.kernel.audit, 'plugin.approve')).filter((e) => e.outcome === 'success');
  assert.deepEqual(
    [row.actor.type, row.details.name, row.details.capabilities],
    ['staff', 'extra', ['events:subscribe']],
  );
  assert.equal(core.get('extra').state, 'awaiting_approval');
  await h.stop();
  const again = await bootMixed(t, { data: [extra()], dir: h.dir });
  assert.equal(again.kernel.loader.core.get('extra').state, 'active');
  await again.stop();
  const changed = await bootMixed(t, { data: [extra(['events:subscribe', 'jobs:register'])], dir: h.dir });
  assert.equal(changed.kernel.loader.core.get('extra').state, 'awaiting_approval');
});

test('the capability confirmation includes the network domains when the plugin declares some', async (t) => {
  const plugin = {
    name: 'caller',
    manifest: { type: 'example', capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
    source: pluginSource('caller'),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  assert.equal((await approve(h, admin.token, 'caller', { capabilities: ['network:fetch'] })).status, 412);
  assert.equal(
    (
      await approve(h, admin.token, 'caller', {
        capabilities: ['network:fetch'],
        network_domains: ['other.example.test'],
      })
    ).status,
    412,
  );
  assert.equal(
    (
      await approve(h, admin.token, 'caller', {
        capabilities: ['network:fetch'],
        network_domains: ['api.example.test'],
      })
    ).status,
    200,
  );
});

const cacheSource = fs.readFileSync(
  new URL('../../../plugin-sdk/fixtures/slots/cache/index.mjs', import.meta.url),
  'utf8',
);
const brokenSource =
  'export const handlers = { get: async () => ({ nope: 1 }), set: async () => ({ nope: 1 }), delete: async () => ({ nope: 1 }), clear: async () => ({ nope: 1 }) };\nexport default { async activate() {}, async dispose() {} };\n';
const cache = (name, source, extraManifest = {}, trust = 'reviewed') => ({
  name,
  trust,
  manifest: { type: 'cache', capabilities: [], slots: [{ slot: 'cache', mode: 'exclusive' }], ...extraManifest },
  source,
});

test('a plugin that replaces a required plugin in an exclusive slot is approved only when the slot suite passes against its bundle', async (t) => {
  const h = await bootMixed(t, {
    image: [cache('core-cache', cacheSource, { required: true }, 'official')],
    data: [
      cache('alt-cache', cacheSource),
      cache('bad-cache', brokenSource),
      { name: 'plain', manifest: { type: 'example', capabilities: [] }, source: pluginSource('plain') },
    ],
  });
  const admin = await adminSession(h);
  const core = h.kernel.loader.core;
  assert.deepEqual(
    ['core-cache', 'alt-cache', 'bad-cache'].map((n) => core.get(n).state),
    ['active', 'awaiting_approval', 'awaiting_approval'],
  );
  const good = await (await approve(h, admin.token, 'alt-cache', { capabilities: [] })).json();
  assert.deepEqual([good.suite_passed, good.replaced_slots], [true, ['cache']]);
  assert.equal((await core.registry.approvalFor('alt-cache', '1.0.0', good.capabilities_hash)).suite_passed, 1);
  const bad = await approve(h, admin.token, 'bad-cache', { capabilities: [] });
  assert.equal(bad.status, 412);
  const failures = (await bad.json()).error.details.failures;
  assert.ok(failures.length > 0 && failures.every((text) => text.startsWith('cache: ')), failures.join('; '));
  assert.equal(await core.registry.approvalFor('bad-cache', '1.0.0', good.capabilities_hash), null);
  assert.ok(
    (await entries(h.kernel.audit, 'plugin.approve')).some(
      (e) => e.outcome === 'denied' && e.details.reason === 'suite_failed',
    ),
  );
  const plain = await (await approve(h, admin.token, 'plain', { capabilities: [] })).json();
  assert.deepEqual([plain.suite_passed, plain.replaced_slots], [false, []]);
  assert.deepEqual(await core.requestDisable('core-cache', { replacement: 'alt-cache' }), {
    plugin: 'core-cache',
    restart_required: true,
  });
});
