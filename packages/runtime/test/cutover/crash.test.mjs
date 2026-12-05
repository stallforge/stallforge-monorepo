import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recoverCutover } from '../../src/cutover/recovery.mjs';
import { Keyring } from '../../src/secrets/keyring.mjs';
import { readBootRecord } from '../../src/store/boot-record.mjs';
import { openSystemStore } from '../../src/store/index.mjs';
import { createAnchorStore } from '../../src/store/retired-store.mjs';
import { freshTarget, skipPg } from './helpers.mjs';

const CHILD = fileURLToPath(new URL('./crash-child.mjs', import.meta.url));
const POINTS = [
  'schema_partial',
  'gate_closed',
  'draining',
  'copy_chunk',
  'verify_partial',
  'verified',
  'swap_started',
  'flipped',
  'rollback_table_dropped',
  'flipped_failure',
  'foreign_table',
  'marker_read_error',
];
const EXPECTED = {
  schema_partial: { action: 'rolled_back', authoritative: 'sqlite' },
  gate_closed: { action: 'rolled_back', authoritative: 'sqlite' },
  draining: { action: 'rolled_back', authoritative: 'sqlite' },
  copy_chunk: { action: 'rolled_back', authoritative: 'sqlite' },
  verify_partial: { action: 'rolled_back', authoritative: 'sqlite' },
  verified: { action: 'rolled_back', authoritative: 'sqlite' },
  swap_started: { action: 'rolled_back', authoritative: 'sqlite' },
  flipped: { action: 'rolled_forward', authoritative: 'postgres' },
  rollback_table_dropped: { action: 'rolled_back', authoritative: 'sqlite' },
  flipped_failure: { action: 'rolled_forward', authoritative: 'postgres' },
  foreign_table: { action: 'none', authoritative: 'sqlite' },
  marker_read_error: { action: 'unknown', authoritative: 'postgres' },
};

const auditRows = Number(process.env.CUTOVER_CRASH_AUDIT ?? (process.env.CUTOVER_LONG === '1' ? 1_000_000 : 2_000));
const runsPerPoint = Number(process.env.CUTOVER_CRASH_RUNS ?? 3);

async function runCrashOnce(t, point, targetEnv, keyEntry) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  const acks = [];
  const child = spawn(
    process.execPath,
    [
      CHILD,
      JSON.stringify({
        dataDir,
        connection: targetEnv.connection,
        plugin: targetEnv.plugin,
        point,
        keyEntry,
        runtimeRole: targetEnv.runtimeRole,
        auditRows,
        chunkRows: 200,
      }),
    ],
    {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: process.env,
    },
  );
  t.after(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const exitPoints = new Set(['flipped_failure', 'foreign_table', 'marker_read_error']);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`timeout waiting for point ${point}`));
    }, 120_000);
    child.on('message', (msg) => {
      if (msg?.type === 'ack') acks.push(msg);
      if (exitPoints.has(point)) {
        if (msg?.type === 'point' && msg.name === point) {
          // child continues and exits on its own for these cases
        }
        if (msg?.type === 'done' || msg?.type === 'error' || msg?.type === 'ready_for_recovery') {
          clearTimeout(timer);
          resolve(undefined);
        }
        return;
      }
      if (msg?.type === 'point' && msg.name === point) {
        clearTimeout(timer);
        child.kill('SIGKILL');
        resolve(undefined);
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    if (exitPoints.has(point)) {
      child.on('close', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    }
  });

  await new Promise((r) => {
    if (child.exitCode !== null || child.signalCode !== null) r(undefined);
    else child.on('close', () => r(undefined));
  });

  const keyring = new Keyring({ id: keyEntry.id, key: Buffer.from(keyEntry.key, 'base64') });
  const raw = await openSystemStore({ dataDir });
  const anchor = createAnchorStore(raw);
  t.after(() => raw.close().catch(() => {}));

  /** @type {any} */
  let openTarget = targetEnv.openTarget;
  if (point === 'marker_read_error') {
    let failOnce = true;
    openTarget = async (connection, plugin) => {
      const opened = await targetEnv.openTarget(connection, plugin);
      const orig = opened.ownerCall.bind(opened);
      opened.ownerCall = async (handler, input) => {
        if (
          failOnce &&
          handler === 'query' &&
          typeof input?.sql === 'string' &&
          /FROM cutover_ledger/i.test(input.sql)
        ) {
          failOnce = false;
          const error = /** @type {Error & { code?: string }} */ (new Error('permission denied'));
          error.code = '42501';
          throw error;
        }
        return orig(handler, input);
      };
      return opened;
    };
  }

  const recovery = await recoverCutover({
    anchor,
    keyring,
    openTarget,
  });
  const expected = EXPECTED[point];
  assert.equal(recovery.action, expected.action, point);
  assert.equal(recovery.authoritative, expected.authoritative, point);

  const record = await readBootRecord(anchor);
  if (expected.authoritative === 'sqlite') {
    assert.equal(record.provider, 'sqlite');
    assert.equal(record.state, 'active');
    assert.equal(anchor.isRetired(), false);
  } else if (expected.action === 'unknown') {
    assert.equal(record.provider, 'postgres');
    assert.equal(record.state, 'active');
    assert.equal(anchor.isRetired(), false);
  } else {
    assert.equal(record.provider, 'postgres');
    assert.equal(record.state, 'active');
    assert.equal(anchor.isRetired(), true);
  }

  if (expected.action === 'unknown') {
    const again = await recoverCutover({
      anchor,
      keyring,
      openTarget: targetEnv.openTarget,
    });
    assert.equal(again.action, 'rolled_forward');
    assert.equal(anchor.isRetired(), true);
  } else {
    const again = await recoverCutover({
      anchor,
      keyring,
      openTarget: targetEnv.openTarget,
    });
    assert.equal(again.action, 'none');
  }
  return { acks, recovery, record };
}

test('crash matrix leaves one authoritative database', { skip: skipPg }, async (t) => {
  const keyEntry = { id: 'kcrash', key: randomBytes(32).toString('base64') };
  for (const point of POINTS) {
    for (let run = 0; run < runsPerPoint; run += 1) {
      await t.test(`${point}#${run + 1}`, async (t2) => {
        const targetEnv = await freshTarget(t2);
        await runCrashOnce(t2, point, targetEnv, keyEntry);
      });
    }
  }
});
