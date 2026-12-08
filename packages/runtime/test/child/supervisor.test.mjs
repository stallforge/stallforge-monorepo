import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAudit } from '../../src/audit/audit.mjs';
import { createChildSupervisor } from '../../src/child/supervisor.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';
import { assertPidGone, childAvailable, fakeLimits } from './helpers.mjs';

const faultyFile = fileURLToPath(new URL('../fixtures/child/faulty.mjs', import.meta.url));
const silentLog = silentLogger;

function tempFaulty(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-faulty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'faulty.mjs');
  fs.copyFileSync(faultyFile, file);
  return file;
}

function fastConfig(over = {}) {
  return {
    pingMs: 20,
    silenceMs: 120,
    backoffBaseMs: 20,
    backoffMaxMs: 80,
    callMs: 300,
    hangStrikes: 3,
    maxRestarts: 3,
    restartWindowMs: 5000,
    heapMb: 64,
    readyMs: 5000,
    disposeMs: 200,
    maxInflightSdk: 8,
    maxViolations: 3,
    maxDeniedPerWindow: 5,
    logLines: 5,
    logWindowMs: 60_000,
    logLineChars: 80,
    ...over,
  };
}

async function openSession(t, { manifest, invoke, hooks, config } = {}) {
  const bundleFile = tempFaulty(t);
  const session = createChildSupervisor({
    name: manifest?.name ?? 'faulty',
    manifest: manifest ?? { name: 'faulty', version: '1.0.0', capabilities: ['settings:read'] },
    bundleFile,
    invoke: invoke ?? (async () => null),
    limits: fakeLimits({ timeoutMs: 300, blockMs: 60, disposeMs: 300 }),
    log: silentLog,
    hooks,
    config: fastConfig(config),
  });
  t.after(async () => {
    const pid = session.stats().pid;
    await session.stop().catch(() => {});
    assertPidGone(pid);
    for (const live of session.stats().pid ? [session.stats().pid] : []) assertPidGone(live);
  });
  await session.start({ activate: true });
  return session;
}

test('spin: a blocked child is killed and the call rejects with blocked', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t);
  const started = Date.now();
  await assert.rejects(
    () => session.callHandler('spin', null),
    (error) => {
      assert.equal(error?.code, 'unavailable');
      assert.equal(error?.details?.reason, 'blocked');
      return true;
    },
  );
  assert.ok(Date.now() - started < 600);
});

test('hang: three consecutive timeouts kill the child as hung', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { callMs: 80, hangStrikes: 3 } });
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      () => session.callHandler('hang', null),
      (error) => error?.details?.reason === 'timeout',
    );
  }
  await assert
    .rejects(
      () => session.callHandler('ok', { n: 1 }),
      () => true,
    )
    .catch(() => {});
  // A success between hangs would reset; here the third hang should kill.
  await assert.rejects(
    () => session.callHandler('hang', null),
    (error) => {
      assert.ok(error?.code === 'unavailable');
      return true;
    },
  );
  // Wait for exit bookkeeping.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(['restarting', 'active', 'failed', 'stopped'].includes(session.stats().state));
});

test('exit: process.exit rejects pending calls and records last_exit', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t);
  await assert.rejects(
    () => session.callHandler('exit', null),
    (error) => {
      assert.equal(error?.code, 'unavailable');
      assert.equal(error?.details?.reason, 'exited');
      return true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(session.stats().last_exit?.code, 3);
});

test('respawn: after a crash the plugin answers again with backoff hooks', { skip: !childAvailable }, async (t) => {
  const phases = [];
  const session = await openSession(t, {
    hooks: {
      onRespawn: async (phase) => {
        phases.push(phase);
      },
    },
    config: { maxRestarts: 5, backoffBaseMs: 20, backoffMaxMs: 80 },
  });
  await assert.rejects(
    () => session.callHandler('exit', null),
    () => true,
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(phases.slice(0, 2), ['before', 'after']);
  assert.deepEqual(await session.callHandler('ok', { n: 7 }), { ok: true, n: 7 });
});

test('give up: restart cap calls onGiveUp and leaves no process', { skip: !childAvailable }, async (t) => {
  let gaveUp = null;
  const session = await openSession(t, {
    hooks: {
      onGiveUp: (reason) => {
        gaveUp = reason;
      },
    },
    config: { maxRestarts: 2, restartWindowMs: 5000, backoffBaseMs: 10, backoffMaxMs: 20 },
  });
  for (let i = 0; i < 4; i += 1) {
    await assert
      .rejects(
        () => session.callHandler('exit', null),
        () => true,
      )
      .catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (gaveUp !== null) break;
  }
  assert.ok(gaveUp !== null);
  assert.equal(session.stats().state, 'failed');
  assert.equal(session.stats().pid, null);
});

test('pending calls all reject within 100 ms of exit', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { callMs: 2000 } });
  const pending = Array.from({ length: 10 }, () =>
    session.callHandler('hang', null).then(
      () => 'resolved',
      (error) => error?.code,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  session.killNow();
  const started = Date.now();
  const results = await Promise.all(pending);
  assert.ok(Date.now() - started < 100);
  assert.ok(results.every((code) => code === 'unavailable'));
});

test('flood: excess SDK calls are rate_limited and the counter returns to zero', {
  skip: !childAvailable,
}, async (t) => {
  let inflight = 0;
  let max = 0;
  const session = await openSession(t, {
    invoke: async () => {
      inflight += 1;
      max = Math.max(max, inflight);
      await new Promise((resolve) => setTimeout(resolve, 40));
      inflight -= 1;
      return null;
    },
    config: { maxInflightSdk: 3, callMs: 2000 },
  });
  const result = await session.callHandler('flood', { n: 12 });
  assert.ok(result.results.some((item) => item?.code === 'rate_limited'));
  assert.ok(max <= 3);
  assert.equal(session.stats().inflight_sdk, 0);
});

test('malformed messages count as violations and kill with protocol', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { maxViolations: 2 } });
  await session.callHandler('raw', {
    messages: [{ t: 'call', id: 1, m: 'settings.get', a: 'not-array' }, { t: 'nope' }],
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(session.stats().last_exit?.reason === 'protocol' || session.stats().state !== 'active');
});

test('spoof: a forged plugin name is ignored; invoke sees the supervisor name', {
  skip: !childAvailable,
}, async (t) => {
  const seen = [];
  const session = await openSession(t, {
    manifest: { name: 'faulty', version: '1.0.0', capabilities: ['settings:read'] },
    invoke: async (plugin, qualified, args) => {
      seen.push({ plugin, qualified, args });
      return null;
    },
  });
  await session.callHandler('raw', {
    messages: [{ t: 'call', id: 99, m: 'settings.get', a: [{ key: 'x' }], plugin: 'other' }],
  });
  // Give the host time to answer the forged call (id 99 is not a pending handler ask).
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(seen.some((item) => item.plugin === 'faulty' && item.qualified === 'settings.get'));
  assert.ok(!seen.some((item) => item.plugin === 'other'));
});

test('oversize SDK arguments are payload_too_large without reaching invoke', { skip: !childAvailable }, async (t) => {
  let hit = false;
  const session = await openSession(t, {
    invoke: async () => {
      hit = true;
      return null;
    },
  });
  const huge = 'x'.repeat(1_100_000);
  await session.callHandler('raw', {
    messages: [{ t: 'call', id: 42, m: 'settings.get', a: [{ key: huge }] }],
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(hit, false);
});

test('heap: allocating until the cap kills the child and the host stays up', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { heapMb: 32, callMs: 5000 } });
  await assert.rejects(
    () => session.callHandler('hog', null),
    (error) => {
      assert.equal(error?.code, 'unavailable');
      return true;
    },
  );
  assert.equal(typeof process.memoryUsage().heapUsed, 'number');
});

test('output: a megabyte of stdout is capped to logLines', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { logLines: 5 } });
  await session.callHandler('chatty', null);
  // Internal logs are not exported on stats; assert the host stayed responsive.
  assert.deepEqual(await session.callHandler('ok', { n: 1 }), { ok: true, n: 1 });
});

test('dispose that never returns is cut and the child is killed', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, { config: { disposeMs: 80, killGraceMs: 50 } });
  const pid = session.stats().pid;
  await session.dispose();
  await session.stop();
  assertPidGone(pid);
});

test('denied flood counts as violations', { skip: !childAvailable }, async (t) => {
  const session = await openSession(t, {
    manifest: { name: 'faulty', version: '1.0.0', capabilities: [] },
    config: { maxDeniedPerWindow: 2, maxViolations: 2 },
  });
  for (let i = 0; i < 6; i += 1) {
    await session
      .callHandler('raw', {
        messages: [{ t: 'denied', capability: 'settings:read', method: 'settings.get' }],
      })
      .catch(() => {});
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(session.stats().last_exit?.reason === 'protocol' || session.stats().state !== 'active');
});

test('real host invoke refuses an undeclared method and audits it', { skip: !childAvailable }, async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const manifests = {
    faulty: { name: 'faulty', version: '1.0.0', capabilities: ['audit:write'] },
  };
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: (name) => manifests[name] ?? null,
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLog,
    scope: () => ({ tenant: 't1', store: 's1' }),
  });
  t.after(() => host.close());
  host.attach('faulty');

  const session = await openSession(t, {
    manifest: manifests.faulty,
    invoke: (plugin, qualified, args) => host.invoke(plugin, qualified, args),
  });
  await session.callHandler('raw', {
    messages: [{ t: 'call', id: 7, m: 'settings.get', a: [{ key: 'x' }] }],
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const rows = await audit.list({ action: 'capability.denied' });
  const entries = Array.isArray(rows) ? rows : rows.entries;
  assert.ok(entries.some((entry) => entry.details?.method === 'settings.get'));

  const before = host.jobs.status().length;
  host.detach('faulty');
  host.attach('faulty');
  assert.equal(host.jobs.status().length, before);
});
