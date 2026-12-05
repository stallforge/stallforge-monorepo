import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createBackground } from '../../src/kernel/background.mjs';
import { createServices } from '../../src/kernel/services.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

test('background enabled for inline, disabled for worker unless forced', async (t) => {
  const store = await openSqliteStore(t);
  const gate = createWriteGate({ drainMs: 500 });
  const services = createServices({ store, config: {}, gate });
  const inline = createBackground({ services, store, config: {}, gate });
  assert.equal(inline.enabled(), true);
  const worker = createBackground({ services, store, config: { jobs: 'worker' }, gate });
  assert.equal(worker.enabled(), false);
  worker.start({ force: true });
  assert.equal(worker.enabled(), true);
  assert.equal(worker.forced(), true);
  await worker.stop();
  assert.equal(worker.enabled(), false);
});

test('background allowRun is false while the gate is held and stop waits for an in-flight tick', async (t) => {
  const store = await openSqliteStore(t);
  const gate = createWriteGate({ drainMs: 500 });
  let ticks = 0;
  const services = createServices({ store, config: { backgroundMs: 20 }, gate });
  services.relay.tick = async () => {
    ticks += 1;
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const background = createBackground({ services, store, config: { backgroundMs: 20 }, gate });
  background.start();
  assert.equal(background.allowRun(), true);
  const release = gate.hold('maintenance');
  assert.equal(background.allowRun(), false);
  release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const stopping = background.stop();
  await stopping;
  const after = ticks;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(ticks, after);
});
