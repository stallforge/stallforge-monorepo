import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pluginSecretEnvName } from '../../src/config/index.mjs';
import { BootAbortError } from '../../src/loader/result.mjs';
import { as, call, makeLayer } from '../http/helpers.mjs';
import { makeParts, writePlugin } from './helpers.mjs';

const READER = 'Bearer reader';
const authenticate = async ({ headers }) =>
  headers.authorization === READER
    ? { id: 'reader-1', type: 'staff', grants: ['greeting:read'] }
    : headers.authorization === 'Bearer nobody'
      ? { id: 'nobody-1', type: 'staff' }
      : null;

describe('boot pipeline', () => {
  let parts;
  const open = async (options) => {
    parts = await makeParts(options);
    return parts;
  };
  const boot = async (extra) => {
    const loader = await parts.makeLoader(extra);
    const summary = await loader.loadAll();
    return { loader, summary, by: (name) => summary.plugins.find((item) => item.name === name) };
  };
  beforeEach(async () => {
    globalThis.__order = [];
    await open();
  });
  afterEach(async () => {
    await parts.close();
  });

  it('activates plugins in dependency order with ties by name and records every state', async () => {
    await parts.install('alpha', { manifest: { dependencies: [{ plugin: 'core-data', range: '^1.0.0' }] } });
    await parts.install('beta');
    await parts.install('core-data');
    const { summary, by } = await boot();
    assert.deepEqual(globalThis.__order, ['up:beta', 'up:core-data', 'up:alpha']);
    assert.deepEqual(summary.order, ['beta', 'core-data', 'alpha']);
    assert.equal(by('alpha').state, 'active');
    const row = await parts.store.get(
      "SELECT state, version, capabilities_hash, bundle_sha256 FROM plugin_registry WHERE name = 'alpha'",
    );
    assert.deepEqual([row.state, row.version, row.bundle_sha256?.length], ['active', '1.0.0', 64]);
  });

  it('switches off disabled entries and marks rows that left the list, writing no audit row twice', async () => {
    await parts.install('stays');
    await parts.install('leaves');
    await parts.install('off', { entryOver: { enabled: false } });
    const first = await boot();
    assert.deepEqual([first.by('off').state, first.by('off').reason], ['deactivated', 'disabled']);
    parts.entries = parts.entries.filter((item) => item.name !== 'leaves');
    parts.writeList(parts.entries);
    await first.loader.close();
    await boot();
    assert.deepEqual(
      await parts.store
        .get("SELECT state, reason_code FROM plugin_registry WHERE name = 'leaves'")
        .then((r) => [r.state, r.reason_code]),
      ['deactivated', 'not_listed'],
    );
    assert.equal(
      (await parts.audit.list({ action: 'plugin.activate', limit: 500 })).filter((row) => row.details.name === 'stays')
        .length,
      1,
    );
  });

  const cases = [
    [
      'an invalid manifest',
      async () => {
        const w = await parts.install('bad-manifest', { approve: false });
        fs.writeFileSync(path.join(w.dir, 'plugin.json'), '{"name":"bad-manifest"}');
      },
      'bad-manifest',
      'manifest_invalid',
      'manifest_invalid',
    ],
    [
      'an SDK range that is not met',
      async () => {
        await parts.install('old-sdk', { manifest: { sdk: '^99.0.0' } });
      },
      'old-sdk',
      'sdk_range_not_supported',
      'sdk_range',
    ],
    [
      'a changed bundle',
      async () => {
        const w = await parts.install('changed');
        fs.appendFileSync(path.join(w.dir, `${w.sha}.mjs`), '\n// x');
      },
      'changed',
      'precondition_failed',
      'bundle_hash_mismatch',
    ],
    [
      'a forbidden import',
      async () => {
        await parts.install('importer', {
          source: "import fs from 'node:fs';\nexport default { activate() { return fs; } };\n",
        });
      },
      'importer',
      'precondition_failed',
      'scan_failed',
    ],
    [
      'trust unreviewed',
      async () => {
        await parts.install('wild', { entryOver: { trust: 'unreviewed' } });
      },
      'wild',
      'precondition_failed',
      'trust_unsupported',
    ],
    [
      'a missing dependency',
      async () => {
        await parts.install('needy', { manifest: { dependencies: [{ plugin: 'ghost', range: '^1.0.0' }] } });
      },
      'needy',
      'precondition_failed',
      'dependency_missing',
    ],
    [
      'a dependency version outside the range',
      async () => {
        await parts.install('base');
        await parts.install('picky', { manifest: { dependencies: [{ plugin: 'base', range: '^2.0.0' }] } });
      },
      'picky',
      'precondition_failed',
      'dependency_range',
    ],
    [
      'a route policy nobody declared',
      async () => {
        await parts.install('loose', {
          manifest: { routes: [{ method: 'GET', path: '/x', handler: 'ping', policy: 'nothing:read' }] },
        });
      },
      'loose',
      'manifest_invalid',
      'policy_undeclared',
    ],
    [
      'a missing required setting',
      async () => {
        await parts.install('needs-region', {
          manifest: { settings: [{ key: 'region', type: 'string', required: true }] },
        });
      },
      'needs-region',
      'not_configured',
      'setting_missing',
    ],
  ];
  for (const [label, setup, name, code, reason] of cases) {
    it(`refuses ${label} with a closed-list code, a reason and a message that names the plugin, without importing it`, async () => {
      await setup();
      const { by } = await boot();
      const found = by(name);
      assert.deepEqual([found.state, found.code, found.reason], ['refused', code, reason]);
      assert.match(found.message, new RegExp(`^plugin ${name}:`));
      assert.equal(globalThis[`probe:${name}`], undefined);
    });
  }

  it('refuses the dependents of a refused plugin and every member of a cycle', async () => {
    await parts.install('base', {
      source: "import fs from 'node:fs';\nexport default { activate() { return fs; } };\n",
    });
    await parts.install('top', { manifest: { dependencies: [{ plugin: 'base', range: '^1.0.0' }] } });
    await parts.install('ping', { manifest: { dependencies: [{ plugin: 'pong', range: '^1.0.0' }] } });
    await parts.install('pong', { manifest: { dependencies: [{ plugin: 'ping', range: '^1.0.0' }] } });
    const { by } = await boot();
    assert.deepEqual([by('top').state, by('top').reason], ['refused', 'dependency_inactive']);
    assert.deepEqual([by('ping').reason, by('pong').reason], ['dependency_cycle', 'dependency_cycle']);
    assert.match(by('ping').message, /ping, pong/);
    assert.deepEqual(globalThis.__order, []);
  });

  it('lets one plugin hold an exclusive slot: the required one wins, otherwise the first by name, and the message names the holder', async () => {
    const claim = { slots: [{ slot: 'cache', mode: 'exclusive' }] };
    await parts.install('cache-a', { manifest: claim });
    await parts.install('cache-b', { manifest: { ...claim, required: true } });
    await parts.install('cache-c', { manifest: claim });
    const { by } = await boot();
    assert.equal(by('cache-b').state, 'active');
    for (const name of ['cache-a', 'cache-c']) {
      assert.deepEqual([by(name).state, by(name).code, by(name).reason], ['refused', 'slot_conflict', 'slot_conflict']);
      assert.match(by(name).message, /already holds it/);
      assert.match(by(name).message, /cache-b/);
    }
  });

  it('aborts boot with exit code 2 before anything starts when a required plugin lacks a setting', async () => {
    await parts.install('aaa-bystander');
    await parts.install('core-pay', {
      manifest: { required: true, settings: [{ key: 'api_key', type: 'secret', required: true }] },
    });
    const loader = await parts.makeLoader();
    await assert.rejects(
      loader.loadAll(),
      (error) =>
        error instanceof BootAbortError &&
        error.exitCode === 2 &&
        /core-pay/.test(error.message) &&
        /api_key/.test(error.message),
    );
    assert.deepEqual(globalThis.__order, []);
  });

  it('reads a secret from its prefixed environment name into the vault, audits no value, and refuses a name collision', async () => {
    const variable = pluginSecretEnvName('payer', 'api_key');
    await parts.close();
    await open({ env: { [variable]: 'sk-test-value-123' } });
    await parts.install('payer', { manifest: { settings: [{ key: 'api_key', type: 'secret', required: true }] } });
    const { by } = await boot();
    assert.equal(by('payer').state, 'active');
    assert.equal(await parts.vault.get(parts.store, { owner: 'payer', name: 'api_key' }), 'sk-test-value-123');
    assert.equal(JSON.stringify(await parts.audit.list({ limit: 500 })).includes('sk-test-value-123'), false);
    await parts.close();
    await open();
    await parts.install('a', { manifest: { settings: [{ key: 'b_c', type: 'secret' }] } });
    await parts.install('a-b', { manifest: { settings: [{ key: 'c', type: 'secret' }] } });
    const second = await boot();
    assert.deepEqual([second.by('a').state, second.by('a-b').reason], ['active', 'secret_env_collision']);
  });

  it('keeps plugins of other types and their dependents dormant before a commerce database exists', async () => {
    await parts.close();
    await open({ dormancy: 'on', stage: 'system' });
    await parts.install('exam');
    await parts.install('dbp', { manifest: { type: 'database' }, entryOver: { trust: 'official' } });
    await parts.install('pay', { manifest: { type: 'payment' } });
    await parts.install('pay-addon', { manifest: { dependencies: [{ plugin: 'pay', range: '^1.0.0' }] } });
    const first = await boot();
    assert.deepEqual(
      ['exam', 'dbp', 'pay', 'pay-addon'].map((name) => first.by(name).state),
      ['active', 'active', 'dormant', 'dormant'],
    );
    assert.deepEqual([first.by('pay').reason, first.by('pay-addon').reason], ['dormant_stage', 'dormant_dependency']);
    assert.equal(globalThis['probe:pay'], undefined);
    await first.loader.close();
    parts.state.stage = 'commerce';
    const second = await boot();
    assert.deepEqual(
      ['pay', 'pay-addon'].map((name) => second.by(name).state),
      ['active', 'active'],
    );
  });

  it('waits for approval, refuses dependents meanwhile, needs a new approval when capabilities change, and trusts the image', async () => {
    await parts.close();
    await open({ image: true });
    await parts.install('needs-ok', { approve: false });
    await parts.install('child', { manifest: { dependencies: [{ plugin: 'needs-ok', range: '^1.0.0' }] } });
    await parts.install('core-x', {
      approve: false,
      root: parts.imageDir,
      entryOver: { dir: path.join(parts.imageDir, 'core-x'), trust: 'official' },
    });
    const first = await boot();
    assert.deepEqual(
      [first.by('needs-ok').state, first.by('needs-ok').code],
      ['awaiting_approval', 'precondition_failed'],
    );
    assert.deepEqual([first.by('child').state, first.by('child').reason], ['refused', 'dependency_inactive']);
    assert.equal(first.by('core-x').state, 'active');
    assert.equal(
      (await parts.store.get("SELECT approved_by FROM plugin_approvals WHERE plugin = 'core-x'")).approved_by,
      'system',
    );
    await first.loader.close();
    await parts.install('needs-ok', { listed: false });
    writePlugin(parts.paths.plugins, 'child', {
      manifest: { dependencies: [{ plugin: 'needs-ok', range: '^1.0.0' }], capabilities: ['events:emit'] },
    });
    const second = await boot();
    assert.equal(second.by('needs-ok').state, 'active');
    assert.deepEqual([second.by('child').state, second.by('child').reason], ['awaiting_approval', 'awaiting_approval']);
  });

  it('registers manifest policies with the plugin as owner and refuses a plugin that takes a core name', async () => {
    await parts.store.transaction((tx) => parts.policies.seedCore(tx));
    await parts.install('owner-x', {
      manifest: { policies: [{ resource: 'greeting', operations: ['read', 'write'] }] },
    });
    await parts.install('thief', { manifest: { policies: [{ resource: 'system', operations: ['read'] }] } });
    const { by } = await boot();
    assert.deepEqual(
      (await parts.policies.list(parts.store, { owner: 'owner-x' })).map((row) => row.policy),
      ['greeting:read', 'greeting:write'],
    );
    assert.deepEqual(
      [by('thief').state, by('thief').code, by('thief').reason],
      ['refused', 'conflict', 'policy_conflict'],
    );
  });

  it('creates the tables a plugin declares before it activates', async () => {
    await parts.install('tabled', {
      manifest: { tables: [{ name: 'notes', columns: [{ name: 'title', type: 'text' }] }] },
    });
    const { by } = await boot();
    assert.equal(by('tabled').state, 'active');
    assert.notEqual(
      await parts.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'p_tabled__notes'"),
      null,
    );
  });

  it('mounts manifest routes under the plugin prefix with the declared policy, stages and error codes, and withholds credentials', async () => {
    const policy = 'greeting:read';
    await parts.install('hello-routes', {
      manifest: {
        policies: [{ resource: 'greeting', operations: ['read'] }],
        routes: [
          { method: 'GET', path: '/greet/:who', handler: 'greet', policy },
          { method: 'GET', path: '/peek', handler: 'peek', policy },
          { method: 'GET', path: '/boom', handler: 'boom', policy },
        ],
      },
    });
    const { loader } = await boot();
    const { layer } = makeLayer(loader.routes(), { authenticate });
    const ok = await call(layer, 'GET', '/plugins/hello-routes/greet/world?q=hi', { headers: as('reader') });
    assert.deepEqual([ok.status, ok.json], [200, { hello: 'world', q: 'hi' }]);
    assert.equal((await call(layer, 'GET', '/plugins/hello-routes/greet/world')).status, 401);
    assert.equal(
      (await call(layer, 'GET', '/plugins/hello-routes/greet/world', { headers: { authorization: 'Bearer nobody' } }))
        .status,
      403,
    );
    const peek = await call(layer, 'GET', '/plugins/hello-routes/peek', { headers: as('reader') });
    assert.equal(peek.json.headers.includes('authorization'), false);
    const boom = await call(layer, 'GET', '/plugins/hello-routes/boom', { headers: as('reader') });
    assert.deepEqual([boom.status, boom.json.error.code], [409, 'conflict']);
    const { layer: early } = makeLayer(loader.routes(), { authenticate, getStage: () => 'setup' });
    assert.equal(
      (await call(early, 'GET', '/plugins/hello-routes/greet/world', { headers: as('reader') })).status,
      404,
    );
  });
});
