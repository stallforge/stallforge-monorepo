// A real kernel over real HTTP with real plugins that misbehave. Limits are lowered through the kernel environment.
import assert from 'node:assert/strict';
import test from 'node:test';
import { envName } from '../../src/config/index.mjs';
import { conformanceAuditView } from '../../src/guard/audit-view.mjs';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { bootMixed, codeOf, until } from '../plugins/world.mjs';

// A loaded runner can pause the whole process for longer than a short block limit, and the guard then blames the plugin.
// Only the tests about block detection lower the limit; the others keep it at the largest allowed value.
const FAST = { [envName('PLUGIN_TIMEOUT_MS')]: '100', [envName('PLUGIN_BLOCK_LIMIT_MS')]: '5000' };
const BLOCK = { ...FAST, [envName('PLUGIN_BLOCK_LIMIT_MS')]: '40' };
const SOURCE = `
export const handlers = {
  go: () => { if (globalThis.__break !== false) throw new Error('boom'); return { ok: true }; },
  hang: () => new Promise(() => {}),
  block: () => { const end = Date.now() + 300; while (Date.now() < end); return null; },
  late: async (input, ctx) => { await ctx.sdk.settings.get('mode'); const end = Date.now() + 400; while (Date.now() < end); return null; },
  domain: async () => { throw Object.assign(new Error('taken'), { code: 'conflict' }); },
  fine: async () => ({ status: 200, body: { ok: true } }),
  denied: async (input, ctx) => { const area = 'events'; return ctx.sdk[area].emit('x', null); },
};
export default { async activate() {}, async dispose() { (globalThis.__order ??= []).push('down'); } };
`;
const guarded = (name = 'guarded') => ({
  name,
  manifest: {
    type: 'example',
    capabilities: ['settings:read'],
    settings: [{ key: 'mode', type: 'string', label: 'Mode', default: 'a' }],
    policies: [{ resource: name, operations: ['read'] }],
    routes: [{ method: 'GET', path: '/fine', handler: 'fine', policy: `${name}:read` }],
  },
  source: SOURCE,
});
const callOf =
  (h, name = 'guarded') =>
  (handler) =>
    h.kernel.loader.core.callHandler(name, handler, null);
const stateOf = (h, name = 'guarded') => h.kernel.loader.core.get(name)?.state;
const trip = async (h, handler, times = 5) => {
  for (let i = 0; i < times; i += 1) await codeOf(callOf(h)(handler));
  await until(() => stateOf(h) === 'deactivated');
};

test('tracer: five synchronous throws deactivate the plugin, the dispose is awaited, the audit rows exist, the route answers 503 and the kernel stays live and ready', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: FAST });
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/plugins/guarded/fine', { token: admin.token })).status, 200);
  await trip(h, 'go');
  const core = h.kernel.loader.core;
  assert.deepEqual([core.get('guarded').state, core.get('guarded').reason], ['deactivated', 'breaker']);
  assert.ok(globalThis.__order.includes('down'));
  assert.equal(await codeOf(callOf(h)('fine')), 'unavailable');
  assert.equal((await h.call('GET', '/plugins/guarded/fine', { token: admin.token })).status, 503);
  assert.equal((await h.call('GET', '/health/live')).status, 200);
  assert.equal((await h.call('GET', '/health/ready')).status, 200);
  const breaker = h.kernel.loader.states().find((s) => s.name === 'guarded');
  assert.deepEqual([breaker.state, breaker.breaker.state, breaker.breaker.reason], ['deactivated', 'open', 'throw']);
  const rows = await h.kernel.audit.list({ limit: 200 });
  assert.equal(rows.filter((e) => e.action === 'plugin.breaker_open').length, 1);
  assert.ok(
    conformanceAuditView(rows).some(
      (e) => e.plugin === 'guarded' && e.action === 'plugin_deactivated' && e.outcome === 'deactivated',
    ),
  );
  assert.deepEqual(h.kernel.loader.states().find((s) => s.name === 'guarded').breaker.state, 'open');
});

test('a plugin that never answers is deactivated by the timeout after five calls', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: FAST });
  await trip(h, 'hang');
  assert.equal(h.kernel.loader.core.get('guarded').reason, 'breaker');
  assert.equal((await h.call('GET', '/health/ready')).status, 200);
});

test('a synchronous block over the limit deactivates the plugin after the first call', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: BLOCK });
  assert.equal(await callOf(h)('block'), null);
  await until(() => stateOf(h) === 'deactivated');
  assert.equal(h.kernel.loader.states().find((s) => s.name === 'guarded').breaker.reason, 'blocked');
  assert.equal((await h.call('GET', '/health/live')).status, 200);
});

test('a block after an await is caught by the loop sampler', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: BLOCK });
  assert.equal(await callOf(h)('late'), null);
  await until(() => stateOf(h) === 'deactivated');
  assert.equal(h.kernel.loader.states().find((s) => s.name === 'guarded').breaker.reason, 'blocked');
  assert.equal((await h.call('GET', '/health/ready')).status, 200);
});

test('domain answers never open the breaker, and denied capability calls are domain answers too', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: FAST });
  for (let i = 0; i < 10; i += 1) assert.equal(await codeOf(callOf(h)('domain')), 'conflict');
  for (let i = 0; i < 10; i += 1) assert.equal(await codeOf(callOf(h)('denied')), 'capability_denied');
  assert.equal(stateOf(h), 'active');
  assert.equal(h.kernel.loader.states()[0].breaker.state, 'closed');
  const view = conformanceAuditView(await h.kernel.audit.list({ limit: 200 }));
  assert.equal(view.filter((e) => e.action === 'capability_denied' && e.plugin === 'guarded').length, 10);
});

test('only an operator action reactivates a plugin the breaker switched off; a restart builds a new guard', async (t) => {
  const h = await bootMixed(t, { image: [guarded()], env: FAST });
  await trip(h, 'go');
  assert.equal(await codeOf(callOf(h)('fine')), 'unavailable');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(stateOf(h), 'deactivated', 'nothing reactivates the plugin by itself');
  globalThis.__break = false;
  const done = await h.kernel.loader.reactivate('guarded', { actor: { type: 'system' } });
  assert.equal(done.state, 'active');
  assert.deepEqual(await callOf(h)('go'), { ok: true });
  assert.equal(h.kernel.loader.states()[0].breaker.state, 'closed');
  await assert.rejects(h.kernel.loader.reactivate('guarded'), (error) => error.code === 'conflict');
  globalThis.__break = true;
  await trip(h, 'go');
  await h.stop();
  const again = await bootMixed(t, { image: [guarded()], env: FAST, dir: h.dir });
  assert.equal(again.kernel.loader.core.get('guarded').state, 'active');
});

test('a timer left running after dispose is audited, cleared and recommends a restart', async (t) => {
  const leaky = {
    name: 'leaky',
    manifest: { type: 'example', capabilities: [] },
    source:
      'export const handlers = {};\nexport default { async activate() { globalThis.__leak = setInterval(() => {}, 1000); }, async dispose() {} };\n',
  };
  const h = await bootMixed(t, { image: [leaky], env: FAST });
  t.after(() => clearInterval(globalThis.__leak));
  const core = h.kernel.loader.core;
  assert.equal(core.status().restartRecommended, false);
  const result = await core.deactivate('leaky', { reason: 'operator' });
  assert.ok(
    result.errors.some((text) => /timers/.test(text)),
    result.errors.join('; '),
  );
  assert.equal(core.status().restartRecommended, true);
  assert.equal((await entries(h.kernel.audit, 'plugin.leak')).length, 1);
});
