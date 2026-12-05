import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { freshTarget, skipPg } from '../cutover/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { adminSession, boot, tempDir, variable } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

function installDatabasePlugin(imageDir) {
  const src = path.dirname(BUNDLE);
  const dest = path.join(imageDir, 'database-postgres');
  fs.cpSync(src, dest, { recursive: true });
  return dest;
}

async function bootForCutover(t, { dir = tempDir(t), dbEnabled = false } = {}) {
  const imageDir = tempDir(t);
  installDatabasePlugin(imageDir);
  writePlugin(imageDir, 'notes', {
    manifest: {
      type: 'example',
      capabilities: ['data:own'],
      tables: [{ name: 'notes', columns: [{ name: 'title', type: 'text' }] }],
      policies: [{ resource: 'notes', operations: ['read', 'write'] }],
    },
    source: [
      'export const handlers = {',
      "  insert: async (input, ctx) => ctx.sdk.data.insert({ table: 'notes', row: input }),",
      '};',
      'export default { async activate() {}, async dispose() {} };',
      '',
    ].join('\n'),
  });
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'database-postgres',
        dir: path.join(imageDir, 'database-postgres'),
        enabled: dbEnabled,
        trust: 'official',
      },
      { name: 'notes', dir: path.join(imageDir, 'notes'), enabled: true, trust: 'official' },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: {
      ...variable('MASTER_KEY', masterKey),
      ...variable('GATE_DRAIN_MS', '2000'),
      ...variable('DRAIN_MS', '1000'),
    },
    imageDir,
    createLoader: (context) =>
      createKernelLoader(context, {
        network: { allowLoopback: true },
        backend: context.backend,
        hostOptions: context.hostOptions,
        scope: context.scope,
      }),
  });
}

test('kernel store refuses writes during a cutover hold', async (t) => {
  const h = await bootForCutover(t);
  await adminSession(h);
  const release = h.kernel.gate.hold('cutover');
  await assert.rejects(
    () => h.kernel.store.run('INSERT INTO settings (id) VALUES (?)', ['x']),
    /unavailable|paused|moved/i,
  );
  release();
  assert.equal(h.kernel.gate.isHeld(), false);
  assert.ok(h.kernel.services);
  assert.ok(h.kernel.background);
  assert.ok(h.kernel.cutover);
  assert.equal(h.kernel.sqliteStore, h.kernel.anchor);
});

test('kernel cutover reaches commerce on postgres without restart', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootForCutover(t, { dbEnabled: false });
  const admin = await adminSession(h);
  const beforePort = h.kernel.address.port;

  const activate = await h.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token });
  assert.equal(activate.status, 200, await activate.text());

  const target = await freshTarget(t);
  const result = await h.kernel.cutover.run({
    connection: target.connection,
    plugin: 'database-postgres',
  });
  assert.equal(result.ok, true);
  assert.equal(result.restart_required ?? false, false);
  assert.equal(h.kernel.store.kind, 'postgres');
  assert.equal(h.kernel.stage.current(), 'commerce');
  assert.equal(h.kernel.address.port, beforePort);

  const scope = await h.kernel.services.scopeResolver.refresh();
  assert.ok(scope.tenant);
  assert.ok(scope.store);

  const inserted = await h.kernel.loader.core.callHandler('notes', 'insert', { title: 'hello' });
  assert.ok(inserted?.id || inserted?.row?.id || inserted);

  const ready = await (await h.call('GET', '/health/ready')).json();
  assert.equal(ready.status, 'ready');

  await assert.rejects(
    () => h.kernel.sqliteStore.run('UPDATE settings SET value_json = ? WHERE id = ?', ['{}', 'missing']),
    /retir|query_only|refuse|read-only|not allowed|boot/i,
  );

  // Outbox append on the runtime role needs RLS scope; emit through the host after scope is set.
  const queued = await h.kernel.loader.host.events.emit(
    'notes',
    'notes.saved',
    { title: 'queued' },
    {
      scope: scope,
    },
  );
  assert.equal(queued.queued, true);
  const tick = await h.kernel.services.relay.tick();
  assert.ok(typeof tick.claimed === 'number');
  // Release plugin pools before freshTarget DROP DATABASE (avoids 57P01 on teardown).
  await h.stop();
});

test('cutover activation failure leaves postgres with restart_required and an open gate', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const h = await bootForCutover(t, { dbEnabled: true });
  await adminSession(h);
  const target = await freshTarget(t);
  h.kernel.cutover.setPrepareHook(() => {
    throw new Error('forced prepare failure');
  });
  const result = await h.kernel.cutover.run({
    connection: target.connection,
    plugin: 'database-postgres',
  });
  assert.equal(result.ok, true);
  assert.equal(result.restart_required, true);
  assert.equal(h.kernel.store.kind, 'postgres');
  assert.equal(h.kernel.gate.isHeld(), false);
  await h.stop();
});
