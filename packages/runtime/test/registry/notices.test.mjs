import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotices } from '../../src/registry/notices.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { tempDir } from '../kernel/helpers.mjs';

async function openNotices(t) {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  let tick = 1_000_000;
  const notices = createNotices({
    store,
    clock: () => new Date(tick),
    newId: () => `n-${tick++}`,
  });
  return {
    store,
    notices,
    advance: (ms) => {
      tick += ms;
    },
  };
}

test('open is idempotent on the unique key', async (t) => {
  const { notices } = await openNotices(t);
  const first = await notices.open({
    kind: 'revoked',
    severity: 'warning',
    plugin: 'widget-x',
    version: '1.0.0',
    code: 'revoked',
    message: 'revoked once',
  });
  assert.equal(first.created, true);
  const second = await notices.open({
    kind: 'revoked',
    severity: 'warning',
    plugin: 'widget-x',
    version: '1.0.0',
    code: 'revoked',
    message: 'revoked again',
  });
  assert.equal(second.created, false);
  assert.equal(second.id, first.id);
  const active = await notices.active();
  assert.equal(active.length, 1);
  assert.equal(active[0].message, 'revoked again');
});

test('close then open reopens the same row and reports created', async (t) => {
  const { notices } = await openNotices(t);
  const first = await notices.open({
    kind: 'sdk_incompatible',
    severity: 'warning',
    plugin: 'widget-x',
    version: '1.0.0@sdk0.4.0',
    code: 'sdk_range_not_supported',
    message: 'range failed',
  });
  await notices.close({
    kind: 'sdk_incompatible',
    plugin: 'widget-x',
    version: '1.0.0@sdk0.4.0',
    code: 'sdk_range_not_supported',
  });
  assert.equal((await notices.active()).length, 0);
  const again = await notices.open({
    kind: 'sdk_incompatible',
    severity: 'warning',
    plugin: 'widget-x',
    version: '1.0.0@sdk0.4.0',
    code: 'sdk_range_not_supported',
    message: 'range failed again',
  });
  assert.equal(again.created, true);
  assert.equal(again.reopened, true);
  assert.equal(again.id, first.id);
  assert.equal((await notices.active()).length, 1);
});

test('active returns newest first and respects the limit', async (t) => {
  const { notices, advance } = await openNotices(t);
  await notices.open({
    kind: 'revoked',
    severity: 'warning',
    plugin: 'a',
    version: '1',
    code: 'revoked',
    message: 'a',
  });
  advance(1000);
  await notices.open({
    kind: 'revoked',
    severity: 'critical',
    plugin: 'b',
    version: '1',
    code: 'revoked_critical',
    message: 'b',
  });
  advance(1000);
  await notices.open({
    kind: 'registry_stale',
    severity: 'warning',
    plugin: 'official',
    version: '12',
    code: 'unreachable',
    message: 'c',
  });
  const all = await notices.active();
  assert.equal(all.length, 3);
  assert.equal(all[0].plugin, 'official');
  assert.equal(all[1].plugin, 'b');
  const limited = await notices.active({ limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].plugin, 'official');
});

test('closeKind closes every code for a kind plugin version', async (t) => {
  const { notices } = await openNotices(t);
  await notices.open({
    kind: 'revoked',
    severity: 'warning',
    plugin: 'widget-x',
    version: '1.0.0',
    code: 'revoked',
    message: 'warn',
  });
  await notices.open({
    kind: 'revoked',
    severity: 'critical',
    plugin: 'widget-x',
    version: '1.0.0',
    code: 'revoked_critical',
    message: 'crit',
  });
  const result = await notices.closeKind({ kind: 'revoked', plugin: 'widget-x', version: '1.0.0' });
  assert.equal(result.closed, 2);
  assert.equal((await notices.active()).length, 0);
});
