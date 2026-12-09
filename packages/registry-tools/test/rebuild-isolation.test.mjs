import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_OS_TARGETS, probeOsNetwork } from '../src/rebuild/os-probe.mjs';
import { CONTROLS, runRebuild } from '../src/rebuild/run.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { rmTree, tempDir } from './helpers.mjs';
import { fakeNode, prepared, TOOLS_ROOT } from './rebuild-helpers.mjs';

const allDenied = () => Object.fromEntries(CONTROLS.map((name) => [name, 'denied']));
const blockedProbe = async () => ({ reachable: [], blocked: ['1.1.1.1:443', '8.8.8.8:443'] });

function listen() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.end());
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function unusedPort() {
  const server = await listen();
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('the OS probe finds a loopback server reachable and an unused port and a documentation address blocked', async () => {
  const server = await listen();
  try {
    const { port } = server.address();
    const free = await unusedPort();
    const result = await probeOsNetwork({
      targets: [`127.0.0.1:${port}`, `127.0.0.1:${free}`, '192.0.2.1:443'],
      timeoutMs: 300,
    });
    assert.deepEqual(result.reachable, [`127.0.0.1:${port}`]);
    assert.deepEqual(result.blocked, [`127.0.0.1:${free}`, '192.0.2.1:443']);
  } finally {
    server.close();
  }
});

test('the OS probe never throws on a malformed target and leaves no socket open', async () => {
  const before = process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length;
  const result = await probeOsNetwork({
    targets: ['nonsense', ':', 'host:notaport', '127.0.0.1:99999'],
    timeoutMs: 200,
  });
  assert.deepEqual(result.reachable, []);
  assert.equal(result.blocked.length, 4);
  await new Promise((resolve) => setImmediate(resolve));
  const after = process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length;
  assert.equal(after, before);
});

test('with the flag a reachable address fails the whole run before any build starts', async () => {
  const calls = [];
  const result = await runRebuild({
    items: [{ name: 'alpha', version: '1.0.0', sourceDir: '/nowhere', expected_sha256: 'a'.repeat(64) }],
    outDir: '/nowhere-out',
    runners: { node: async () => calls.push('node') },
    toolsRoot: TOOLS_ROOT,
    requireOsIsolation: true,
    osProbe: async () => ({ reachable: ['1.1.1.1:443'], blocked: ['8.8.8.8:443'] }),
  });
  assert.equal(result.code, 1);
  assert.match(result.out, /^fail isolation_failed - - .*1\.1\.1\.1:443/m);
  assert.deepEqual(calls, []);
});

test('without the flag the OS probe is skipped and the output says so in one line', async () => {
  let probed = false;
  const result = await runRebuild({
    items: [],
    outDir: '/nowhere-out',
    runners: defaultRunners,
    requireOsIsolation: false,
    osProbe: async () => {
      probed = true;
      return { reachable: [], blocked: [] };
    },
  });
  assert.equal(probed, false);
  assert.equal(result.code, 0);
  assert.equal(result.out, 'nothing to rebuild');
});

test('a skipped probe is one line of the output when there is something to rebuild', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const result = await runRebuild({
      items: [p.item],
      outDir: out,
      runners: defaultRunners,
      toolsRoot: TOOLS_ROOT,
      requireOsIsolation: false,
    });
    assert.equal(result.code, 0, result.out);
    const lines = result.out.split('\n');
    assert.equal(lines.filter((line) => line.startsWith('os isolation check skipped')).length, 1);
    assert.equal(lines[1], `ok ${p.item.name} 0.1.0 ${p.item.expected_sha256}`);
    assert.match(lines[2], /^summary ok 1 failed 0$/);
    assert.equal(result.out.includes('\u001b'), false, 'no color codes');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a control that is not denied fails the item, names the control and removes the output folder', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const stale = path.join(out, `${p.item.name}-0.1.0`);
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, 'index.mjs'), 'old');
    const probes = allDenied();
    probes.spawn = 'allowed';
    const result = await runRebuild({
      items: [p.item],
      outDir: out,
      runners: fakeNode({ probes }),
      toolsRoot: TOOLS_ROOT,
      requireOsIsolation: true,
      osProbe: blockedProbe,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, new RegExp(`^fail isolation_failed ${p.item.name} 0\\.1\\.0 .*spawn`, 'm'));
    assert.equal(fs.existsSync(stale), false);
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('environment keys in the child fail the item as an isolation failure', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const result = await runRebuild({
      items: [p.item],
      outDir: out,
      runners: fakeNode({ envKeys: 3 }),
      toolsRoot: TOOLS_ROOT,
      requireOsIsolation: false,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /^fail isolation_failed .* env_keys/m);
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('one run reports every problem and exits non-zero while still listing the item that passed', async () => {
  const good = await prepared();
  const bad = await prepared({ name: 'other-demo' });
  const out = tempDir('rebuild-out-');
  try {
    const result = await runRebuild({
      items: [{ ...bad.item, expected_sha256: 'd'.repeat(64) }, good.item],
      outDir: out,
      runners: defaultRunners,
      toolsRoot: TOOLS_ROOT,
      requireOsIsolation: false,
    });
    assert.equal(result.code, 1);
    assert.match(
      result.out,
      new RegExp(
        `^fail rebuild_mismatch other-demo 0\\.1\\.0 rebuilt [0-9a-f]{64} but the entry says ${'d'.repeat(64)}$`,
        'm',
      ),
    );
    assert.match(result.out, new RegExp(`^ok gate-demo 0\\.1\\.0 ${good.item.expected_sha256}$`, 'm'));
    assert.match(result.out, /^summary ok 1 failed 1$/m);
  } finally {
    rmTree(out);
    good.dispose();
    bad.dispose();
  }
});

test('a version already published with the same hash is still rebuilt and marked unchanged', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    let calls = 0;
    const counting = {
      node: (args, options) => {
        calls += 1;
        return defaultRunners.node(args, options);
      },
    };
    const previousIndex = {
      plugins: [{ name: p.item.name, version: '0.1.0', bundle: { sha256: p.item.expected_sha256, bytes: 1 } }],
    };
    const result = await runRebuild({
      items: [p.item],
      outDir: out,
      runners: counting,
      toolsRoot: TOOLS_ROOT,
      requireOsIsolation: false,
      previousIndex,
    });
    assert.equal(result.code, 0, result.out);
    assert.equal(calls, 1);
    assert.match(result.out, new RegExp(`^ok ${p.item.name} 0\\.1\\.0 ${p.item.expected_sha256} unchanged$`, 'm'));
  } finally {
    rmTree(out);
    p.dispose();
  }
});

// CI runs this file a second time inside a network namespace with REBUILD_OS_LAYER=1. Without the variable the test
// only checks that the control answers for every address; with it, both public addresses must be unreachable.
test('the OS probe against the real default addresses (strict only inside the network namespace)', async () => {
  const targets = DEFAULT_OS_TARGETS;
  const result = await probeOsNetwork({ targets, timeoutMs: 3000 });
  assert.equal(result.reachable.length + result.blocked.length, targets.length);
  if (process.env.REBUILD_OS_LAYER === '1') {
    assert.deepEqual(result.reachable, []);
    assert.deepEqual(result.blocked, [...targets]);
  }
});
