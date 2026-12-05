import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RESTART_RECOMMENDED_AFTER } from '../src/host-fake.mjs';
import { checkEntryPath, loadPlugin, SDK_VERSION, unloadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir, withTimerCheck } from '../src/testkit.mjs';

const plain = `export default { async activate() {}, async dispose() {} };`;
const load = (fixture, manifest, files = {}) => loadPlugin({ dir: makePluginDir({ manifest, files }), ...fixture });

test('a valid plugin goes active and its manifest was normalized', async () => {
  const fixture = createFixture();
  const loaded = await load(fixture, baseManifest({ entry: 'index.mjs' }), { 'index.mjs': plain });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  assert.deepEqual(loaded.plugin.manifest.slots, []);
  assert.ok(Object.isFrozen(loaded.plugin.ctx));
  assert.deepEqual(Object.keys(loaded.plugin.ctx).sort(), ['plugin', 'sdk']);
});

test('refusals: bad manifest, sdk range, import failure, missing activate, missing handler, activate failure', async () => {
  const fixture = createFixture();
  const bad = await load(fixture, baseManifest({ name: 'Bad Name' }));
  assert.equal(bad.state, 'refused');
  assert.ok(bad.errors.some((message) => message.startsWith('/name:')));
  const range = await load(fixture, baseManifest({ sdk: '^9.0.0' }));
  assert.equal(range.state, 'refused');
  assert.equal(range.code, 'sdk_range_not_supported');
  assert.equal(range.errors[0], `plugin needs sdk ^9.0.0 but this host runs sdk ${SDK_VERSION}`);
  const syntax = await load(fixture, baseManifest({ entry: 'index.mjs' }), { 'index.mjs': 'export default {' });
  assert.equal(syntax.state, 'refused');
  assert.match(syntax.errors[0], /entry failed to import/);
  const noActivate = await load(fixture, baseManifest({ entry: 'index.mjs' }), { 'index.mjs': 'export default {};' });
  assert.match(noActivate.errors[0], /activate/);
  const noHandler = await load(
    fixture,
    baseManifest({ entry: 'index.mjs', routes: [{ method: 'GET', path: '/x', handler: 'getX', policy: 'public' }] }),
    { 'index.mjs': plain },
  );
  assert.match(noHandler.errors[0], /handler "getX" named in routes/);
  const throws = await load(fixture, baseManifest({ name: 'thrower', entry: 'index.mjs' }), {
    'index.mjs': 'export default { async activate() { throw new Error("no"); } };',
  });
  assert.equal(throws.state, 'refused');
  assert.match(throws.errors[0], /activate failed: no/);
  await assert.rejects(
    () => fixture.host.callHandler('thrower', 'x'),
    (error) => error.code === 'unknown_plugin',
  );
  assert.equal(fixture.host.isAttached('Bad Name'), false);
});

test('a plugin name can only be loaded once at a time', async () => {
  const fixture = createFixture();
  const first = await load(fixture, baseManifest());
  assert.equal(first.state, 'active');
  const second = await load(fixture, baseManifest());
  assert.equal(second.state, 'refused');
  assert.equal(second.code, 'conflict');
});

test('an entry that leaves the plugin folder is refused and the file outside is never imported', async () => {
  const fixture = createFixture();
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-outer-'));
  const inner = path.join(parent, 'inner');
  fs.mkdirSync(inner);
  fs.writeFileSync(
    path.join(parent, 'outside.mjs'),
    'globalThis.outsideEntryRan = true;\nexport default { async activate() {} };',
  );
  fs.writeFileSync(
    path.join(inner, 'plugin.json'),
    JSON.stringify(baseManifest({ name: 'escaper', entry: '../outside.mjs' })),
  );
  // Through the loader the manifest rule on parent segments refuses first, before any code is imported.
  const loaded = await loadPlugin({ dir: inner, ...fixture });
  assert.equal(loaded.state, 'refused');
  assert.ok(
    loaded.errors.some((message) => message.startsWith('/entry:')),
    loaded.errors.join('; '),
  );
  assert.equal(globalThis.outsideEntryRan, undefined);
  assert.equal(fixture.host.isAttached('escaper'), false);
  // The loader's own containment check, the second layer, gives the exact text for every way out.
  const refusal = 'entry escapes the plugin folder';
  assert.equal(checkEntryPath(inner, '../outside.mjs'), refusal);
  assert.equal(checkEntryPath(inner, 'sub/../../outside.mjs'), refusal);
  assert.equal(checkEntryPath(inner, path.join(parent, 'outside.mjs')), refusal);
  assert.equal(checkEntryPath(inner, 'index.mjs'), null);
  assert.equal(checkEntryPath(inner, 'sub/index.mjs'), null);
});

const claim = (name, slot, mode) => baseManifest({ name, type: slot, slots: [{ slot, mode }] });

test('a second claimant of an exclusive slot fails at activation, and the slot frees when the first is unloaded', async () => {
  const fixture = createFixture();
  const first = await load(fixture, claim('pg-one', 'database', 'exclusive'));
  assert.equal(first.state, 'active');
  const second = await load(fixture, claim('pg-two', 'database', 'exclusive'));
  assert.equal(second.state, 'refused');
  assert.equal(second.code, 'slot_conflict');
  assert.match(second.errors[0], /slot database is already active with plugin pg-one/);
  assert.equal(fixture.host.isAttached('pg-two'), false);
  await unloadPlugin(first, fixture.host);
  const third = await load(fixture, claim('pg-two', 'database', 'exclusive'));
  assert.equal(third.state, 'active', third.errors.join('; '));
});

test('the exclusive claim is checked before any plugin code runs', async () => {
  const fixture = createFixture();
  await load(fixture, claim('pg-one', 'database', 'exclusive'));
  globalThis.__lifecycleImported = false;
  const second = await load(
    fixture,
    { ...claim('pg-two', 'database', 'exclusive'), entry: 'index.mjs' },
    {
      'index.mjs': 'globalThis.__lifecycleImported = true; export default { async activate() {} };',
    },
  );
  assert.equal(second.code, 'slot_conflict');
  assert.equal(globalThis.__lifecycleImported, false);
});

test('a forbidden import is refused with precondition_failed before any slot claim', async () => {
  const fixture = createFixture();
  const holder = await load(fixture, claim('pg-one', 'database', 'exclusive'));
  assert.equal(holder.state, 'active');
  const refused = await load(
    fixture,
    { ...claim('pg-two', 'database', 'exclusive'), entry: 'index.mjs' },
    {
      'index.mjs': "import fs from 'node:fs';\nexport default { async activate() {} };",
    },
  );
  assert.equal(refused.state, 'refused');
  assert.equal(refused.code, 'precondition_failed');
  assert.ok(refused.errors.every((item) => item.includes('pg-two')));
  assert.equal(fixture.host.isAttached('pg-one'), true);
  assert.equal(fixture.host.isAttached('pg-two'), false);
});

test('multi and fan-out slots accept several plugins, and a scoped exclusive slot is per scope value', async () => {
  const fixture = createFixture();
  for (const [slot, mode] of [
    ['payment', 'multi'],
    ['audit-sink', 'fan-out'],
  ]) {
    assert.equal((await load(fixture, claim(`${slot}-a`, slot, mode))).state, 'active');
    assert.equal((await load(fixture, claim(`${slot}-b`, slot, mode))).state, 'active');
  }
  const email = baseManifest({
    name: 'mail-a',
    type: 'notification',
    slots: [{ slot: 'notification', mode: 'exclusive', scope_value: 'email' }],
  });
  const sms = baseManifest({
    name: 'sms-a',
    type: 'notification',
    slots: [{ slot: 'notification', mode: 'exclusive', scope_value: 'sms' }],
  });
  const email2 = { ...email, name: 'mail-b' };
  assert.equal((await load(fixture, email)).state, 'active');
  assert.equal((await load(fixture, sms)).state, 'active');
  assert.equal((await load(fixture, email2)).code, 'slot_conflict');
});

test('a manifest that claims another mode than the registry never reaches the host', async () => {
  const fixture = createFixture();
  const result = await load(fixture, claim('wrong', 'payment', 'exclusive'));
  assert.equal(result.state, 'refused');
  assert.match(result.errors[0], /has mode "multi" in the registry/);
});

test('dispose is awaited before the plugin is detached', async () => {
  const fixture = createFixture();
  const source = `export const state = { closed: false };
export default { async activate() {}, async dispose() { await new Promise((resolve) => { setTimeout(resolve, 30); }); state.closed = true; } };`;
  const loaded = await load(fixture, baseManifest({ name: 'slow-close', entry: 'index.mjs' }), { 'index.mjs': source });
  const result = await unloadPlugin(loaded, fixture.host);
  assert.equal(result.state, 'disposed');
  assert.equal(loaded.plugin.module.state.closed, true);
  assert.equal(fixture.host.isAttached('slow-close'), false);
});

test('a dispose that never finishes is cut off with dispose_timeout and the plugin is still detached', async () => {
  const fixture = createFixture();
  const source = 'export default { async activate() {}, async dispose() { await new Promise(() => {}); } };';
  const loaded = await load(fixture, baseManifest({ name: 'stuck', entry: 'index.mjs' }), { 'index.mjs': source });
  const result = await unloadPlugin(loaded, fixture.host, { timeoutMs: 50 });
  assert.equal(result.state, 'dispose_failed');
  assert.deepEqual(result.errors, ['dispose_timeout']);
  assert.equal(fixture.host.isAttached('stuck'), false);
});

test('a dispose that throws is reported and the plugin is still detached', async () => {
  const fixture = createFixture();
  const source = 'export default { async activate() {}, async dispose() { throw new Error("close failed"); } };';
  const loaded = await load(fixture, baseManifest({ name: 'throws-on-close', entry: 'index.mjs' }), {
    'index.mjs': source,
  });
  const result = await unloadPlugin(loaded, fixture.host);
  assert.equal(result.state, 'dispose_failed');
  assert.match(result.errors[0], /close failed/);
  assert.equal(fixture.host.isAttached('throws-on-close'), false);
});

const rawTimer = 'export default { async activate() { setInterval(() => {}, 60000); }, async dispose() {} };';
const clearedTimer = `let handle;
export default { async activate() { handle = setInterval(() => {}, 60000); }, async dispose() { clearInterval(handle); } };`;
const declaredJob = `export default { async activate() {}, async dispose() {} };
export const handlers = { async tick() { return null; } };`;

test('negative control: the test kit fails a plugin that leaves a raw timer running', async () => {
  const fixture = createFixture();
  await assert.rejects(
    () =>
      withTimerCheck(async () => {
        const loaded = await load(fixture, baseManifest({ name: 'leaky', entry: 'index.mjs' }), {
          'index.mjs': rawTimer,
        });
        await unloadPlugin(loaded, fixture.host);
      }),
    /raw timer/,
  );
});

test('a plugin that clears its own timer in dispose, and one that uses a declared job, leave nothing behind', async () => {
  const fixture = createFixture();
  await withTimerCheck(async () => {
    const one = await load(fixture, baseManifest({ name: 'tidy', entry: 'index.mjs' }), { 'index.mjs': clearedTimer });
    await unloadPlugin(one, fixture.host);
    const two = await load(
      fixture,
      baseManifest({ name: 'jobber', entry: 'index.mjs', jobs: [{ id: 'tick', handler: 'tick', every_ms: 5000 }] }),
      { 'index.mjs': declaredJob },
    );
    assert.equal(fixture.host.listJobs().length, 1);
    await unloadPlugin(two, fixture.host);
    assert.equal(fixture.host.listJobs().length, 0);
  });
});

test('every load gets a fresh module instance', async () => {
  const fixture = createFixture();
  const source = `globalThis.__evaluations = (globalThis.__evaluations ?? 0) + 1;
export const stamp = globalThis.__evaluations;
export default { async activate() {}, async dispose() {} };`;
  globalThis.__evaluations = 0;
  const dir = makePluginDir({
    manifest: baseManifest({ name: 'fresh', entry: 'index.mjs' }),
    files: { 'index.mjs': source },
  });
  const one = await loadPlugin({ dir, ...fixture });
  await unloadPlugin(one, fixture.host);
  const two = await loadPlugin({ dir, ...fixture });
  assert.equal(one.plugin.module.stamp, 1);
  assert.equal(two.plugin.module.stamp, 2);
});

test('the host counts loaded versions and recommends a restart at 10', async () => {
  const fixture = createFixture();
  assert.equal(RESTART_RECOMMENDED_AFTER, 10);
  for (let n = 1; n <= 10; n += 1) {
    const loaded = await load(fixture, baseManifest({ name: 'counted', version: `0.1.${n}` }));
    assert.equal(loaded.state, 'active');
    assert.equal(fixture.host.loadedVersionsSinceStart(), n);
    assert.equal(fixture.host.restartRecommended(), n >= 10, `after ${n} loads`);
    await unloadPlugin(loaded, fixture.host);
  }
});

test('a plugin whose entry imports node:fs is refused before an exclusive slot claim', async () => {
  const fixture = createFixture();
  const holder = await load(
    fixture,
    baseManifest({
      name: 'holder',
      slots: [{ slot: 'database', mode: 'exclusive' }],
    }),
  );
  assert.equal(holder.state, 'active', holder.errors.join('; '));
  const refused = await load(
    fixture,
    baseManifest({
      name: 'intruder',
      entry: 'index.mjs',
      slots: [{ slot: 'database', mode: 'exclusive' }],
    }),
    { 'index.mjs': "import fs from 'node:fs';\nexport default { async activate() {} };" },
  );
  assert.equal(refused.state, 'refused');
  assert.equal(refused.code, 'precondition_failed');
  assert.ok(refused.errors.some((item) => item.includes('intruder')));
  assert.equal(fixture.host.isAttached('holder'), true);
  assert.equal(fixture.host.isAttached('intruder'), false);
  await unloadPlugin(holder, fixture.host);
});
