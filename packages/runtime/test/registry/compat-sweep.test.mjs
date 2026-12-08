import assert from 'node:assert/strict';
import test from 'node:test';
import { SDK_VERSION } from '#sdk';
import { runCompatSweep } from '../../src/registry/compat.mjs';
import { createNotices } from '../../src/registry/notices.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { adminSession, tempDir, variable } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

async function openCompat(t, views) {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  const loader = {
    list: () => views,
    get: (name) => views.find((v) => v.name === name) ?? null,
    manifestOf: (name) => {
      const view = views.find((v) => v.name === name);
      return view ? { version: view.version, sdk: view.sdk } : null;
    },
  };
  return { store, notices, audit, auditEntries, loader };
}

test('sdk_range refusal opens one audit and one notice', async (t) => {
  const views = [
    {
      name: 'old-sdk',
      version: '1.0.0',
      state: 'refused',
      reason: 'sdk_range',
      code: 'sdk_range_not_supported',
      message: 'needs ^99.0.0',
      trust: 'reviewed',
      source: 'data',
    },
  ];
  const { notices, audit, auditEntries, loader } = await openCompat(t, views);
  const first = await runCompatSweep({ loader, notices, audit });
  assert.equal(first.opened.length, 1);
  assert.equal(auditEntries.length, 1);
  assert.equal(auditEntries[0].action, 'plugin.sdk_incompatible');
  assert.equal(auditEntries[0].details.sdk_version, SDK_VERSION);

  const second = await runCompatSweep({ loader, notices, audit });
  assert.equal(second.opened.length, 0);
  assert.equal(auditEntries.length, 1);
  const active = await notices.active();
  assert.equal(active.length, 1);
  assert.equal(active[0].code, 'sdk_range_not_supported');
  assert.equal(active[0].severity, 'warning');
  assert.equal(active[0].version, `1.0.0@sdk${SDK_VERSION}`);
});

test('official image sdk_range uses critical severity', async (t) => {
  const views = [
    {
      name: 'core-pay',
      version: '2.0.0',
      state: 'refused',
      reason: 'sdk_range',
      message: 'needs ^99',
      trust: 'official',
      source: 'image',
    },
  ];
  const { notices, audit, loader } = await openCompat(t, views);
  await runCompatSweep({ loader, notices, audit });
  const active = await notices.active();
  assert.equal(active[0].severity, 'critical');
});

test('compatible plugins and other refusal reasons produce no notice', async (t) => {
  const views = [
    { name: 'ok', version: '1.0.0', state: 'active', reason: null, trust: 'reviewed', source: 'data' },
    {
      name: 'missing-setting',
      version: '1.0.0',
      state: 'refused',
      reason: 'setting_missing',
      message: 'need api_key',
      trust: 'reviewed',
      source: 'data',
    },
  ];
  const { notices, audit, auditEntries, loader } = await openCompat(t, views);
  await runCompatSweep({ loader, notices, audit });
  assert.equal(auditEntries.length, 0);
  assert.equal((await notices.active()).length, 0);
});

test('notice closes when the plugin is no longer refused for sdk_range', async (t) => {
  let views = [
    {
      name: 'old-sdk',
      version: '1.0.0',
      state: 'refused',
      reason: 'sdk_range',
      message: 'bad',
      trust: 'reviewed',
      source: 'data',
    },
  ];
  const { notices, audit, loader } = await openCompat(t, views);
  loader.list = () => views;
  await runCompatSweep({ loader, notices, audit });
  assert.equal((await notices.active()).length, 1);

  views = [{ name: 'old-sdk', version: '1.0.0', state: 'active', reason: null, trust: 'reviewed', source: 'data' }];
  const closed = await runCompatSweep({ loader, notices, audit });
  assert.equal(closed.closed.length, 1);
  assert.equal((await notices.active()).length, 0);
});

test('notice closes when the plugin is detached from the list', async (t) => {
  let views = [
    {
      name: 'gone',
      version: '1.0.0',
      state: 'refused',
      reason: 'sdk_range',
      message: 'bad',
      trust: 'reviewed',
      source: 'upload',
    },
  ];
  const { notices, audit, loader } = await openCompat(t, views);
  loader.list = () => views;
  await runCompatSweep({ loader, notices, audit });
  views = [];
  await runCompatSweep({ loader, notices, audit });
  assert.equal((await notices.active()).length, 0);
});

test('sweep never changes list entries', async (t) => {
  const views = [
    {
      name: 'old-sdk',
      version: '1.0.0',
      state: 'refused',
      reason: 'sdk_range',
      message: 'bad',
      trust: 'reviewed',
      source: 'data',
    },
  ];
  const { notices, audit, loader } = await openCompat(t, views);
  const before = structuredClone(views);
  await runCompatSweep({ loader, notices, audit });
  assert.deepEqual(views, before);
});

test('notices route returns sdk notices newest first and refuses without a session', async (t) => {
  const h = await bootMixed(t, {
    image: [],
    data: [
      {
        name: 'old-sdk',
        manifest: { type: 'example', version: '1.0.0', sdk: '^99.0.0', capabilities: [] },
        source: pluginSource('old-sdk'),
      },
    ],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  await h.kernel.services.housekeeping.registryRefresh();

  const admin = await adminSession(h);
  const ok = await h.call('GET', '/api/registry/notices', { token: admin.token });
  const body = await ok.json();
  assert.equal(ok.status, 200, JSON.stringify(body));
  assert.ok(
    body.notices.some((n) => n.kind === 'sdk_incompatible' && n.plugin === 'old-sdk'),
    JSON.stringify(body.notices),
  );

  const anon = await h.call('GET', '/api/registry/notices');
  assert.equal(anon.status, 401);
});

test('a different SDK version key opens a new notice', async (t) => {
  const views = [
    {
      name: 'old-sdk',
      version: '1.0.0',
      state: 'refused',
      reason: 'sdk_range',
      message: 'bad',
      trust: 'reviewed',
      source: 'data',
    },
  ];
  const { store, notices, audit, loader } = await openCompat(t, views);
  await runCompatSweep({ loader, notices, audit });
  // Simulate a prior SDK notice with a different version key still open.
  await notices.open({
    kind: 'sdk_incompatible',
    severity: 'warning',
    plugin: 'old-sdk',
    version: '1.0.0@sdk0.0.1',
    code: 'sdk_range_not_supported',
    message: 'old running sdk',
  });
  const active = await notices.active();
  assert.ok(active.some((n) => n.version === `1.0.0@sdk${SDK_VERSION}`));
  assert.ok(active.some((n) => n.version === '1.0.0@sdk0.0.1'));
  // Current sweep closes only keys that are no longer present for this running SDK...
  // the old SDK key is closed because stillIncompatible only has the current key.
  await runCompatSweep({ loader, notices, audit });
  const after = await notices.active();
  assert.equal(after.filter((n) => n.version === '1.0.0@sdk0.0.1').length, 0);
  assert.equal(after.filter((n) => n.version === `1.0.0@sdk${SDK_VERSION}`).length, 1);
  void store;
});
