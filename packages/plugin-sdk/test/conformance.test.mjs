import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFORMANCE_GROUPS, createTestkitAdapter, runHostConformance } from '../src/conformance/index.mjs';
import { baseManifest, makePluginDir } from '../src/testkit.mjs';

const failures = (report) =>
  report.results.filter((item) => item.status === 'fail').map((item) => `${item.group}/${item.id}: ${item.message}`);

test('the guard group passes on the testkit host (first tracer path: adapter, runner, guard)', async () => {
  const report = await runHostConformance(createTestkitAdapter(), { only: ['guard'] });
  assert.deepEqual(failures(report), []);
  assert.equal(report.results.length, 6);
  assert.equal(report.ok, true);
});

test('the whole suite passes on the testkit host, every group has cases, and nothing is skipped', async () => {
  const report = await runHostConformance(createTestkitAdapter());
  assert.deepEqual(failures(report), []);
  assert.equal(report.ok, true);
  assert.ok(report.results.length >= 35, `only ${report.results.length} cases`);
  for (const group of CONFORMANCE_GROUPS)
    assert.ok(
      report.results.some((item) => item.group === group),
      `no case in ${group}`,
    );
  assert.ok(report.results.every((item) => item.status === 'pass'));
});

// Negative controls: a host that is wrong in one way must fail the matching group.
const wrap = (change) => {
  const adapter = createTestkitAdapter();
  return { name: 'broken', create: async (options) => change(await adapter.create(options)) };
};

test('negative control: a host whose handler errors never reach the caller fails the capability and guard groups', async () => {
  const swallowing = wrap((host) => ({
    ...host,
    callHandler: async (...args) => host.callHandler(...args).catch(() => null),
  }));
  const report = await runHostConformance(swallowing, { only: ['capabilities', 'guard'] });
  assert.equal(report.ok, false);
  assert.ok(report.results.some((item) => item.group === 'guard' && item.status === 'fail'));
  assert.ok(report.results.some((item) => item.group === 'capabilities' && item.status === 'fail'));
});

test('negative control: a host that activates every plugin fails the load-and-refuse group', async () => {
  const lenient = wrap((host) => ({
    ...host,
    load: async (dir) => ({ ...(await host.load(dir)), state: 'active', code: null, errors: [] }),
  }));
  const report = await runHostConformance(lenient, { only: ['load-and-refuse'] });
  assert.equal(report.ok, false);
});

test('negative control: a host that never deactivates fails the guard group', async () => {
  const stubborn = wrap((host) => ({ ...host, state: async () => 'active' }));
  const report = await runHostConformance(stubborn, { only: ['guard'] });
  assert.equal(report.ok, false);
});

test('a skipped group needs a stated reason, an unknown group is refused, and a skip is reported as skipped', async () => {
  const adapter = createTestkitAdapter();
  await assert.rejects(() => runHostConformance(adapter, { skip: { guard: '' } }), TypeError);
  await assert.rejects(() => runHostConformance(adapter, { skip: { nope: 'because it is not there' } }), TypeError);
  const report = await runHostConformance(adapter, {
    only: ['guard', 'slots'],
    skip: { guard: 'the kernel has its own guard run' },
  });
  assert.ok(report.results.filter((item) => item.group === 'guard').every((item) => item.status === 'skipped'));
  assert.ok(report.results.filter((item) => item.group === 'slots').every((item) => item.status === 'pass'));
  assert.equal(report.ok, true);
});

test('an adapter or an instance that lacks methods is refused before any case runs', async () => {
  await assert.rejects(() => runHostConformance({ name: 'x' }), TypeError);
  const report = await runHostConformance({ name: 'x', create: () => ({ load() {} }) }, { only: ['slots'] });
  assert.equal(report.ok, false);
  assert.match(report.results[0].message, /lacks: unload/);
});

test('the testkit adapter hands the network option to its host: the fetchImpl gets the call with secrets filled in', async () => {
  const dir = makePluginDir({
    manifest: baseManifest({
      name: 'fetch-probe',
      entry: 'index.mjs',
      capabilities: ['network:fetch'],
      network: { domains: ['provider.invalid'] },
      settings: [{ key: 'api_key', type: 'secret', label: 'Key', required: true }],
    }),
    files: {
      'index.mjs': `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async probe(_input, ctx) {
    const answer = await ctx.sdk.network.fetch('https://provider.invalid/x', {
      headers: { Authorization: 'Bearer {{secret.api_key}}' },
      response: 'text',
    });
    return { status: answer.status, body: answer.body_text };
  },
};
`,
    },
  });
  const seen = [];
  const host = await createTestkitAdapter().create({
    network: {
      fetchImpl: async (url, init) => {
        seen.push({ url: String(url), authorization: init.headers.Authorization });
        return new Response(`echo ${init.headers.Authorization}`, { status: 201 });
      },
    },
  });
  try {
    assert.equal((await host.load(dir)).state, 'active');
    host.setSecret('fetch-probe', 'api_key', 'fake-secret-value');
    assert.deepEqual(await host.callHandler('fetch-probe', 'probe', {}), {
      status: 201,
      body: 'echo Bearer [redacted]',
    });
    assert.deepEqual(seen, [{ url: 'https://provider.invalid/x', authorization: 'Bearer fake-secret-value' }]);
  } finally {
    await host.close();
  }
  await assert.rejects(() => createTestkitAdapter().create({ network: { proxy: true } }), TypeError);
});
