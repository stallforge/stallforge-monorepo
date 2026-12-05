// Snapshot build/restore for conformance slots: equivalence, isolation, corruption, names, fresh switch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pgEnv } from '../support/pg-env.mjs';
import { pickSlot, SLOT_PATTERN, slotCount, slotName, templateNameFor } from './pg-slots.mjs';
import { buildSnapshot, restoreSlot, slotConnection, verifySnapshot } from './pg-snapshot.mjs';

const env = pgEnv();

test('slot names outside the pattern are refused before any SQL', () => {
  const zero = slotName(0);
  assert.equal(SLOT_PATTERN.test(zero), true);
  assert.equal(SLOT_PATTERN.test(slotName(12)), true);
  assert.equal(SLOT_PATTERN.test('rt_abc'), false);
  assert.equal(SLOT_PATTERN.test('postgres'), false);
  assert.equal(SLOT_PATTERN.test('conf_slot_0'), false);
  assert.throws(() => slotName(-1), /slot/);
  assert.throws(() => slotName(100), /slot/);
  assert.match(zero, /^sft_[0-9a-f]{8}_slot_0$/);
  assert.ok(slotCount() >= 1);
  assert.ok(slotCount() <= 4 || Number(process.env.CONFORMANCE_SLOTS) > 0);
  assert.match(templateNameFor(zero), /^sft_[0-9a-f]{8}_tpl_0$/);
  assert.throws(() => {
    const previous = process.env.CONFORMANCE_SLOT;
    try {
      process.env.CONFORMANCE_SLOT = 'not_a_slot';
      pickSlot();
    } finally {
      if (previous === undefined) delete process.env.CONFORMANCE_SLOT;
      else process.env.CONFORMANCE_SLOT = previous;
    }
  }, /not a slot database name/);
});

test('CONFORMANCE_FRESH forces the full-cutover path; without it only the first case of a group is fresh', async () => {
  const { createPgKernelAdapter } = await import('./pg-kernel-adapter.mjs');
  const previous = process.env.CONFORMANCE_FRESH;
  try {
    process.env.CONFORMANCE_FRESH = '1';
    const adapter = createPgKernelAdapter();
    assert.equal(typeof adapter.create, 'function');
    // The adapter exposes whether the next create would use fresh cutover when env is set.
    assert.equal(adapter.wouldUseFresh?.('guard'), true);
    delete process.env.CONFORMANCE_FRESH;
    const again = createPgKernelAdapter();
    assert.equal(again.wouldUseFresh?.('guard'), true); // first case of group
    again.markGroupSeen?.('guard');
    assert.equal(again.wouldUseFresh?.('guard'), false);
  } finally {
    if (previous === undefined) delete process.env.CONFORMANCE_FRESH;
    else process.env.CONFORMANCE_FRESH = previous;
  }
});

test('equivalence: restored slot dump matches a fresh cutover after normalization', async (t) => {
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const slot = slotName(0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conf-snap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snap = await buildSnapshot({ slot, root, t });
  verifySnapshot(snap.snapshotDir);
  const restoredDir = path.join(root, 'restored-data');
  await restoreSlot({
    slot,
    template: snap.template,
    snapshotDir: snap.snapshotDir,
    dataDir: restoredDir,
    imageDir: snap.imageDir,
  });
  const fresh = await buildSnapshot({ slot: slotName(1), root: path.join(root, 'fresh'), t, asFreshCompare: true });
  const { normalizeDump, dumpInstance } = await import('./pg-snapshot.mjs');
  const a = normalizeDump(await dumpInstance({ dataDir: restoredDir, connection: slotConnection(slot) }));
  const b = normalizeDump(await dumpInstance({ dataDir: fresh.dataDir, connection: fresh.connection }));
  assert.deepEqual(a, b);
});

test('isolation: a second restore on the same slot does not see the first case writes', async (t) => {
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const { openSlot } = await import('../database/pg-slot.mjs');
  const slot = slotName(0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conf-iso-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snap = await buildSnapshot({ slot, root, t });
  const dataA = path.join(root, 'data-a');
  const dataB = path.join(root, 'data-b');
  await restoreSlot({
    slot,
    template: snap.template,
    snapshotDir: snap.snapshotDir,
    dataDir: dataA,
    imageDir: snap.imageDir,
  });
  const marker = `iso_${Date.now()}`;
  const handle = await openSlot();
  try {
    const conn = slotConnection(slot);
    await handle.call('query', {
      connection: conn,
      role: 'owner',
      sql: `CREATE TABLE IF NOT EXISTS isolation_probe (id text PRIMARY KEY)`,
      params: [],
      mode: 'run',
    });
    await handle.call('query', {
      connection: conn,
      role: 'owner',
      sql: `INSERT INTO isolation_probe (id) VALUES (?)`,
      params: [marker],
      mode: 'run',
    });
  } finally {
    await handle.close().catch(() => {});
  }
  await restoreSlot({
    slot,
    template: snap.template,
    snapshotDir: snap.snapshotDir,
    dataDir: dataB,
    imageDir: snap.imageDir,
  });
  const check = await openSlot();
  try {
    const found = await check.call('query', {
      connection: slotConnection(slot),
      role: 'owner',
      sql: `SELECT to_regclass('isolation_probe') AS name`,
      params: [],
      mode: 'one',
    });
    assert.equal(found.rows?.[0]?.name, null);
  } finally {
    await check.close().catch(() => {});
  }
});

test('corruption: flipping one byte in the snapshot fails verify; rebuild then passes', async (t) => {
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const slot = slotName(2);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conf-corrupt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snap = await buildSnapshot({ slot, root, t });
  verifySnapshot(snap.snapshotDir);
  const victim = path.join(snap.snapshotDir, 'plugins.json');
  const bytes = fs.readFileSync(victim);
  bytes[0] = bytes[0] ^ 0xff;
  fs.writeFileSync(victim, bytes);
  assert.throws(() => verifySnapshot(snap.snapshotDir), /checksum|corrupt|snapshot/i);
  const rebuilt = await buildSnapshot({ slot, root, t, force: true });
  verifySnapshot(rebuilt.snapshotDir);
});
