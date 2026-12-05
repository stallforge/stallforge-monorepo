import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAudit } from '../../src/audit/audit.mjs';
import { envName } from '../../src/config/index.mjs';
import { capabilitiesHash } from '../../src/loader/index.mjs';
import { createPluginRegistry } from '../../src/loader/registry.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from './world.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const plugin = {
  name: 'extra',
  manifest: { type: 'example', capabilities: ['events:subscribe'], events: { subscribes: ['ping'] } },
  source: pluginSource('extra'),
};
const run = (dir, ...args) =>
  spawnSync(process.execPath, [path.join(ROOT, 'src/main.mjs'), 'plugin', ...args], {
    env: { ...process.env, [envName('DATA_DIR')]: dir },
    encoding: 'utf8',
  });

test('the approve command confirms the lists, records the approval, audits the command-line actor and is refused for mismatches and missing data', async (t) => {
  const h = await bootMixed(t, { data: [plugin] });
  await h.stop();
  const bare = run(h.dir);
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /usage/);
  assert.equal(run(h.dir, 'approve', 'extra').status, 2);
  assert.equal(run(h.dir, 'approve', 'extra', '--capabilities').status, 2);
  const unknown = run(h.dir, 'approve', 'nobody', '--capabilities', '');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /not in the plugin list/);
  const wrong = run(h.dir, 'approve', 'extra', '--capabilities', 'jobs:register');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /do not match/);
  const missing = run(path.join(h.dir, 'nowhere'), 'approve', 'extra', '--capabilities', 'events:subscribe');
  assert.equal(missing.status, 2);
  const ok = run(h.dir, 'approve', 'extra', '--capabilities', 'events:subscribe');
  assert.equal(ok.status, 0, ok.stderr);
  const printed = JSON.parse(ok.stdout);
  assert.deepEqual(
    [printed.created, printed.restart_required, printed.capabilities],
    [true, true, ['events:subscribe']],
  );
  const { store } = await prepareSystemStore({ dataDir: h.dir });
  const audit = createAudit({ store });
  try {
    assert.notEqual(
      await createPluginRegistry({ store, audit }).approvalFor('extra', '1.0.0', capabilitiesHash(plugin.manifest)),
      null,
    );
    const rows = await audit.list({ action: 'plugin.approve' });
    assert.deepEqual(rows.map((r) => [r.outcome, r.actor.type, r.actor.id]).sort(), [
      ['denied', 'system', 'command-line'],
      ['success', 'system', 'command-line'],
    ]);
  } finally {
    await audit.close();
    await store.close();
  }
  const started = await bootMixed(t, { data: [plugin], dir: h.dir });
  assert.equal(started.kernel.loader.core.get('extra').state, 'active');
});
