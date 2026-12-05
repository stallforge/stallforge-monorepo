import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createPluginRegistry } from '../../src/loader/registry.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { as, call, makeLayer } from '../http/helpers.mjs';
import { makeParts, pluginSource } from './helpers.mjs';

const authenticate = async ({ headers }) =>
  headers.authorization === 'Bearer reader' ? { id: 'reader-1', type: 'staff', grants: ['greeting:read'] } : null;
const routed = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};
const slow = (name) =>
  pluginSource(name, {
    dispose: `await new Promise((resolve) => setTimeout(resolve, 80)); globalThis.__order.push('disposed:${name}');`,
  });

describe('lifecycle', () => {
  let parts;
  beforeEach(async () => {
    globalThis.__order = [];
    parts = await makeParts();
  });
  afterEach(async () => {
    await parts.close();
  });
  const boot = async (extra) => {
    const loader = await parts.makeLoader(extra);
    await loader.loadAll();
    return loader;
  };
  const listed = () => JSON.parse(fs.readFileSync(parts.paths.pluginList, 'utf8'));

  it('deactivation awaits dispose, makes handlers reject and routes answer 503, and writes state and audit', async () => {
    await parts.install('slowpoke', { manifest: routed, source: slow('slowpoke') });
    const loader = await boot();
    const { layer } = makeLayer(loader.routes(), { authenticate });
    assert.equal((await call(layer, 'GET', '/plugins/slowpoke/greet/a', { headers: as('reader') })).status, 200);
    const result = await loader.deactivate('slowpoke', { reason: 'breaker', message: 'opened by the breaker' });
    assert.deepEqual([result.disposed, result.errors], ['disposed', []]);
    assert.ok(globalThis.__order.includes('disposed:slowpoke'));
    await assert.rejects(loader.callHandler('slowpoke', 'ping'), (error) => error.code === 'unavailable');
    assert.equal((await call(layer, 'GET', '/plugins/slowpoke/greet/a', { headers: as('reader') })).status, 503);
    assert.deepEqual([loader.get('slowpoke').state, loader.get('slowpoke').reason], ['deactivated', 'breaker']);
    assert.equal((await parts.audit.list({ action: 'plugin.deactivate' })).length, 1);
  });

  it('audits a dispose that never finishes and a timer leak, and recommends a restart', async () => {
    await parts.install('leaky', { source: pluginSource('leaky', { dispose: 'await new Promise(() => {});' }) });
    const loader = await boot({ limits: { disposeMs: 50 }, timerCount: (name) => (name === 'leaky' ? 2 : 0) });
    const result = await loader.deactivate('leaky');
    assert.deepEqual([result.disposed, result.errors.includes('dispose_timeout')], ['dispose_failed', true]);
    assert.equal((await parts.audit.list({ action: 'plugin.leak' })).length, 1);
    assert.deepEqual([loader.status().restartRecommended, loader.status().reasons.length], [true, 1]);
  });

  it('reactivation loads a fresh module and about ten loads after boot recommend a restart, logged once', async () => {
    const lines = [];
    await parts.install('fresh');
    const loader = await boot({ log: createLogger({ write: (line) => lines.push(line) }) });
    for (let round = 1; round <= 10; round += 1) {
      await loader.deactivate('fresh', { reason: 'breaker' });
      await loader.reactivate('fresh');
      assert.equal(loader.status().restartRecommended, round >= 10, `round ${round}`);
    }
    assert.equal(globalThis['probe:fresh'], 11);
    assert.deepEqual([loader.status().loads, loader.status().loadsAfterBoot], [11, 10]);
    assert.equal(lines.filter((line) => line.includes('restart_recommended')).length, 1);
    assert.equal(loader.get('fresh').state, 'active');
  });

  it('cannot reactivate a plugin that is active or was switched off in the list', async () => {
    await parts.install('plain');
    const loader = await boot();
    await assert.rejects(loader.reactivate('plain'), (error) => error.code === 'conflict');
    await loader.requestDisable('plain');
    await assert.rejects(loader.reactivate('plain'), (error) => error.code === 'precondition_failed');
    await assert.rejects(loader.reactivate('ghost'), (error) => error.code === 'not_found');
  });

  it('keeps required plugins and plugins that others depend on, and edits the list for the rest', async () => {
    await parts.install('core-a', { manifest: { required: true } });
    await parts.install('base');
    await parts.install('dep', { manifest: { dependencies: [{ plugin: 'base', range: '^1.0.0' }] } });
    await parts.install('plain');
    const loader = await boot();
    await assert.rejects(
      loader.requestDisable('core-a'),
      (error) => error.code === 'precondition_failed' && /required core plugin/.test(error.message),
    );
    await assert.rejects(
      loader.requestDisable('core-a', { remove: true }),
      (error) => error.code === 'precondition_failed',
    );
    await assert.rejects(loader.requestDisable('base'), (error) => /dep depend on it/.test(error.message));
    assert.deepEqual(await loader.requestDisable('plain'), { plugin: 'plain', restart_required: false });
    assert.equal(listed().find((item) => item.name === 'plain').enabled, false);
    assert.equal(loader.get('plain').state, 'deactivated');
    await assert.rejects(loader.callHandler('plain', 'ping'), (error) => error.code === 'unavailable');
    await loader.requestDisable('dep', { remove: true });
    assert.equal(
      listed().some((item) => item.name === 'dep'),
      false,
    );
    assert.deepEqual(await loader.requestEnable('plain'), { plugin: 'plain', restart_required: true });
    assert.equal(listed().find((item) => item.name === 'plain').enabled, true);
    assert.equal(loader.get('plain').state, 'deactivated');
    await assert.rejects(loader.requestEnable('ghost'), (error) => error.code === 'not_found');
    await loader.close();
    const next = await boot();
    assert.equal(next.get('plain').state, 'active');
  });

  it('lets a required plugin go only to a claimant of its exclusive slot whose approval records a passed contract suite', async () => {
    const claim = { slots: [{ slot: 'cache', mode: 'exclusive' }] };
    await parts.install('cache-core', { manifest: { ...claim, required: true } });
    const alt = await parts.install('cache-alt', { manifest: claim });
    const loader = await boot();
    assert.equal(loader.get('cache-alt').reason, 'slot_conflict');
    await assert.rejects(loader.requestDisable('cache-core', { replacement: 'cache-alt' }), (error) =>
      /no recorded pass/.test(error.message),
    );
    await assert.rejects(
      loader.requestDisable('cache-core', { replacement: 'ghost' }),
      (error) => error.code === 'precondition_failed',
    );
    const registry = createPluginRegistry({ store: parts.store, audit: parts.audit });
    await parts.store.transaction((tx) =>
      registry.recordApproval(tx, { manifest: alt.manifest, approvedBy: 'test', suitePassed: true }),
    );
    assert.deepEqual(await loader.requestDisable('cache-core', { replacement: 'cache-alt' }), {
      plugin: 'cache-core',
      restart_required: true,
    });
    assert.equal(loader.get('cache-core').reason, 'replaced');
    await loader.close();
    const next = await boot();
    assert.deepEqual([next.get('cache-core').state, next.get('cache-alt').state], ['deactivated', 'active']);
  });

  it('runs activation and handler calls under the guard but disposes without it', async () => {
    const labels = [];
    let blocked = false;
    const guard = {
      limits: { timeoutMs: 5000 },
      isOpen: () => blocked,
      run: (plugin, label, fn) => {
        labels.push(`${plugin}:${label}`);
        return blocked
          ? Promise.reject(Object.assign(new Error('open'), { code: 'unavailable' }))
          : Promise.resolve().then(fn);
      },
    };
    await parts.install('guarded');
    const loader = await boot({ guard });
    await loader.callHandler('guarded', 'ping', { n: 1 });
    assert.deepEqual(labels, ['guarded:activate', 'guarded:handler ping']);
    blocked = true;
    await assert.rejects(loader.callHandler('guarded', 'ping'), (error) => error.code === 'unavailable');
    await loader.deactivate('guarded', { reason: 'breaker' });
    assert.ok(globalThis.__order.includes('down:guarded'));
  });

  it('disposes in reverse activation order on close', async () => {
    await parts.install('first');
    await parts.install('second', { manifest: { dependencies: [{ plugin: 'first', range: '^1.0.0' }] } });
    const loader = await boot();
    globalThis.__order = [];
    await loader.close();
    assert.deepEqual(globalThis.__order, ['down:second', 'down:first']);
  });
});
