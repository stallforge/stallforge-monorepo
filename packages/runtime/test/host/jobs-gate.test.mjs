import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createJobs } from '../../src/host/jobs.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';

test('a due job records gate_held while a hold is active and runs after release; drain waits for a running job', async (t) => {
  delete globalThis.__ticks;
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('worker', {
    manifest: {
      capabilities: ['jobs:register'],
      jobs: [
        { id: 'tick', handler: 'tick', every_ms: 60000 },
        { id: 'slow', handler: 'slow', every_ms: 60000 },
      ],
    },
    source: pluginSource('worker', {
      extra:
        'tick: async () => { globalThis.__ticks = (globalThis.__ticks ?? 0) + 1; return { ticked: true }; }, slow: async () => new Promise((resolve) => setTimeout(() => resolve({ slow: true }), 40)),',
    }),
  });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  const gate = createWriteGate();
  const jobs = createJobs({
    call: loader.callHandler,
    manifestOf: loader.manifestOf,
    isActive: (n) => loader.get(n)?.state === 'active',
    log: silentLogger,
    allowRun: () => !gate.isHeld(),
  });
  jobs.attach('worker');

  const release = gate.hold('maintenance', { exemptible: true });
  await jobs.runJob('worker', 'tick');
  const held = jobs.status().find((row) => row.id === 'tick');
  assert.equal(held?.last?.code, 'gate_held');
  assert.equal(globalThis.__ticks ?? 0, 0);
  release();
  await jobs.runJob('worker', 'tick');
  assert.equal(globalThis.__ticks, 1);

  gate.addDrainable('jobs', () => jobs.settled());
  const running = jobs.runJob('worker', 'slow');
  assert.equal((await gate.drain({ timeoutMs: 200 })).ok, true);
  await running;
});
