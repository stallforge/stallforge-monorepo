import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SDK_VERSION } from '#sdk';
import { resolveLimits } from '#sdk/host-contract';
import { checkSdkRange, readBundle, readManifest, scanBundle } from '../../src/loader/bundle.mjs';
import { createInstances, createTimeoutGuard } from '../../src/loader/instance.mjs';
import { LoadRefusal } from '../../src/loader/result.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { makeParts, pluginSource } from './helpers.mjs';

describe('from a plugin folder to a live instance', () => {
  let parts;
  beforeEach(async () => {
    globalThis.__order = [];
    parts = await makeParts();
  });
  afterEach(async () => {
    await parts.close();
  });

  async function ready(name, options = {}) {
    const written = await parts.install(name, { listed: false, approve: false, ...options });
    const entry = { name, dir: written.dir, trust: 'reviewed' };
    const { manifest, manifestBytes } = readManifest(entry);
    checkSdkRange(entry, manifest, SDK_VERSION);
    const bundle = readBundle(entry, manifest, manifestBytes);
    scanBundle(entry, manifest, bundle.source);
    return { name, manifest, file: bundle.file, sha256: bundle.sha256 };
  }
  const instancesWith = (limits = {}, extra = {}) => {
    const resolved = resolveLimits(limits);
    return createInstances({
      audit: parts.audit,
      guard: createTimeoutGuard({ limits: resolved }),
      limits: resolved,
      log: silentLogger,
      invoke: async () => null,
      ...extra,
    });
  };

  it('tracer: a verified bundle activates, answers a handler call and denies an undeclared capability with an audit row', async () => {
    const instances = instancesWith();
    await instances.attach(await ready('hello'));
    assert.deepEqual(await instances.callHandler('hello', 'ping', { n: 2 }), { pong: 2 });
    await assert.rejects(instances.callHandler('hello', 'tryNet'), (error) => error.code === 'capability_denied');
    const rows = await parts.audit.list({ action: 'capability.denied' });
    assert.equal(rows.length, 1);
    assert.deepEqual(
      [rows[0].outcome, rows[0].details.capability, rows[0].details.method],
      ['denied', 'network:fetch', 'network.fetch'],
    );
  });

  it('migration 0040 created the registry tables', async () => {
    for (const table of ['plugin_registry', 'plugin_approvals', 'plugin_declarations']) {
      assert.notEqual(
        await parts.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [table]),
        null,
        table,
      );
    }
  });

  it('crosses plain data only and reports errors with listed codes', async () => {
    const instances = instancesWith();
    await instances.attach(await ready('plain'));
    await assert.rejects(
      instances.callHandler('plain', 'ping', { when: new Date() }),
      (error) => error.code === 'not_plain',
    );
    await assert.rejects(instances.callHandler('plain', 'nothing'), (error) => error.code === 'unknown_handler');
    await assert.rejects(instances.callHandler('plain', 'boom'), (error) => error.code === 'conflict');
    await assert.rejects(
      instances.callHandler('plain', 'crash'),
      (error) => error.code === 'handler_failed' && /plain failure/.test(error.message),
    );
    await assert.rejects(instances.callHandler('absent', 'ping'), (error) => error.code === 'unavailable');
  });

  it('gives every load a fresh module instance', async () => {
    const instances = instancesWith();
    const loaded = await ready('again');
    await instances.attach(loaded);
    await instances.detach('again');
    await instances.attach(loaded);
    assert.equal(globalThis['probe:again'], 2);
    assert.equal(instances.loads(), 2);
  });

  it('awaits dispose before detach returns and calls the detach hook', async () => {
    const seen = [];
    const instances = instancesWith({}, { onDetached: async (name, reason) => void seen.push([name, reason]) });
    await instances.attach(
      await ready('slow', {
        source: pluginSource('slow', {
          dispose: "await new Promise((resolve) => setTimeout(resolve, 80)); globalThis.__order.push('disposed:slow');",
        }),
      }),
    );
    const result = await instances.detach('slow', { reason: 'operator' });
    assert.deepEqual(result, { state: 'disposed', errors: [] });
    assert.deepEqual(globalThis.__order, ['up:slow', 'disposed:slow', 'down:slow']);
    assert.deepEqual(seen, [['slow', 'operator']]);
    assert.equal(instances.has('slow'), false);
  });

  it('cuts off an activate that never answers, with the timeout reason', async () => {
    const instances = instancesWith({ timeoutMs: 50 });
    const hanging = await ready('hang', { source: pluginSource('hang', { activate: 'await new Promise(() => {});' }) });
    await assert.rejects(
      instances.attach(hanging),
      (error) =>
        error instanceof LoadRefusal && error.reason === 'activate_timeout' && /^plugin hang:/.test(error.message),
    );
    assert.equal(instances.has('hang'), false);
  });

  it('cuts off a dispose that never answers, detaches anyway, audits the leak and recommends a restart', async () => {
    const instances = instancesWith({ disposeMs: 50 }, { timerCount: () => 1 });
    await instances.attach(
      await ready('stuck', { source: pluginSource('stuck', { dispose: 'await new Promise(() => {});' }) }),
    );
    const result = await instances.detach('stuck');
    assert.equal(result.state, 'dispose_failed');
    assert.ok(result.errors.includes('dispose_timeout'));
    assert.equal(instances.has('stuck'), false);
    assert.equal(instances.leaked(), true);
    assert.equal((await parts.audit.list({ action: 'plugin.leak' })).length, 1);
  });

  it('refuses an entry that does not import or lacks an exported handler', async () => {
    const instances = instancesWith();
    const noActivate = await ready('bare', { source: 'export const handlers = {};\nexport default {};\n' });
    await assert.rejects(instances.attach(noActivate), (error) => error.reason === 'import_failed');
    const missing = await ready('missing', {
      manifest: { routes: [{ method: 'GET', path: '/x', handler: 'absent', policy: 'system:read' }] },
    });
    await assert.rejects(
      instances.attach(missing),
      (error) => error.reason === 'import_failed' && /absent/.test(error.message),
    );
  });
});
