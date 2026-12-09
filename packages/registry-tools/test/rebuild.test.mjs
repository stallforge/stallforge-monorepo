import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareVersion } from '../src/entries/prepare.mjs';
import { fetchSources } from '../src/rebuild/fetch.mjs';
import { buildIsolated, CHILD_FILE, CONTROLS, permissionArgs, rebuildItem } from '../src/rebuild/run.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { rmTree, tempDir, writeJson } from './helpers.mjs';
import { createPluginRepo, pointerFor } from './plugin-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, '../src');
// In this workspace the author tooling is linked from sibling folders, so the readable tool folder is the workspace root.
const TOOLS_ROOT = fs.realpathSync(path.resolve(here, '../../..'));

/** Prepares the fixture plugin the way the registry does and returns the source tree and the entry. */
async function prepared(options) {
  const fixture = await createPluginRepo(options);
  const work = tempDir('rebuild-work-');
  const result = await prepareVersion({
    pointer: pointerFor(fixture),
    version: '0.1.0',
    workDir: work,
    runners: fixture.runners,
    now: new Date('2027-01-03T00:00:00.000Z'),
  });
  assert.equal(result.ok, true, (result.problems ?? []).join('\n'));
  return {
    fixture,
    work,
    entry: result.entry,
    item: {
      name: fixture.name,
      version: '0.1.0',
      sourceDir: result.sourceDir,
      expected_sha256: result.entry.bundle.sha256,
    },
    dispose() {
      fixture.dispose();
      rmTree(work);
    },
  };
}

function spy() {
  const calls = [];
  return {
    calls,
    node: (args, options) => {
      calls.push({ args, options });
      return defaultRunners.node(args, options);
    },
  };
}

test('permissionArgs is exactly the pinned list of grants', () => {
  const args = permissionArgs({ sourceDir: '/s', outDir: '/o', toolsRoot: '/t', childFile: '/c.mjs' });
  assert.deepEqual(args, [
    '--permission',
    '--allow-fs-read=/s',
    '--allow-fs-read=/t',
    '--allow-fs-read=/c.mjs',
    '--allow-fs-write=/o',
    '--allow-addons',
    '/c.mjs',
    '/s',
    '/o',
  ]);
  for (const grant of ['child-process', 'worker', 'wasi', 'net', 'inspector']) {
    assert.equal(
      args.some((arg) => arg.includes(grant)),
      false,
      `no ${grant} grant`,
    );
  }
});

test('runners.node passes exactly the given environment and an empty one by default', async () => {
  const empty = await defaultRunners.node(['-p', 'JSON.stringify(Object.keys(process.env))']);
  assert.equal(empty.code, 0);
  assert.deepEqual(JSON.parse(empty.stdout), []);
  const given = await defaultRunners.node(['-p', 'JSON.stringify(Object.keys(process.env))'], { env: { ONLY: '1' } });
  assert.deepEqual(JSON.parse(given.stdout), ['ONLY']);
});

test('buildIsolated starts the child only through runners.node with the pinned arguments and no environment', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const runners = spy();
    const result = await buildIsolated({ runners, item: p.item, outDir: out, toolsRoot: TOOLS_ROOT });
    assert.equal(result.ok, true, result.detail);
    assert.equal(runners.calls.length, 1);
    const [{ args, options }] = runners.calls;
    const source = fs.realpathSync(p.item.sourceDir);
    const scratch = args[args.length - 1];
    assert.equal(path.dirname(scratch), source, 'the one writable folder sits inside the readable source folder');
    assert.deepEqual(
      args,
      permissionArgs({ sourceDir: source, outDir: scratch, toolsRoot: TOOLS_ROOT, childFile: CHILD_FILE }),
    );
    assert.deepEqual(options.env, {});
    assert.equal(Object.keys(options.env).length, 0);
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('the isolated rebuild equals the hash of the prepared entry and every control is denied', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const result = await rebuildItem({ item: p.item, outDir: out, toolsRoot: TOOLS_ROOT });
    assert.equal(result.ok, true, result.detail);
    assert.equal(result.sha256, p.entry.bundle.sha256);
    assert.deepEqual(Object.keys(result.result.probes).sort(), [...CONTROLS].sort());
    for (const name of CONTROLS) assert.equal(result.result.probes[name], 'denied', name);
    assert.equal(result.result.env_keys, 0);
    assert.ok(fs.existsSync(path.join(out, `${p.item.name}-0.1.0`, 'index.mjs')));
    assert.equal(
      fs.readdirSync(p.item.sourceDir).some((name) => name.startsWith('.rebuild-')),
      false,
    );
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('one hex character of difference in the expected hash fails with both hashes named', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const expected = p.item.expected_sha256;
    const changed = `${expected.slice(0, -1)}${expected.endsWith('0') ? '1' : '0'}`;
    const result = await rebuildItem({
      item: { ...p.item, expected_sha256: changed },
      outDir: out,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_mismatch');
    assert.ok(result.detail?.includes(expected));
    assert.ok(result.detail?.includes(changed));
    assert.equal(fs.existsSync(path.join(out, `${p.item.name}-0.1.0`)), false, 'a mismatched result is discarded');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a source tree changed by one byte after the entry was prepared fails as a mismatch', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const file = path.join(p.item.sourceDir, 'src', 'index.ts');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('Hello, '));
    fs.writeFileSync(file, text.replace('Hello, ', 'Hallo, '));
    const result = await rebuildItem({ item: p.item, outDir: out, toolsRoot: TOOLS_ROOT });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_mismatch');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

/** A stand-in child that writes the bundle folder it was told to and prints what the test says. */
function fakeNode({ probes, envKeys = 0, lie, code = 0, stderr = '', tamper = false, noFolder = false }) {
  return {
    node: async (args, options) => {
      const real = await defaultRunners.node(args, options);
      const rows = real.stdout.split('\n').filter((line) => line.startsWith('{'));
      const report = JSON.parse(rows[0]);
      const done = JSON.parse(rows[1]);
      const scratch = args[args.length - 1];
      if (tamper) fs.appendFileSync(path.join(scratch, done.folder, 'index.mjs'), '//x');
      if (noFolder) fs.rmSync(path.join(scratch, done.folder), { recursive: true });
      const lines = [
        JSON.stringify({ probes: probes ?? report.probes, env_keys: envKeys }),
        JSON.stringify({ folder: done.folder, sha256: lie ?? done.sha256 }),
      ];
      return { code, stdout: `${lines.join('\n')}\n`, stderr };
    },
  };
}

test('the parent recomputes the hash from the files and ignores the number the child printed', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const runners = fakeNode({ lie: 'f'.repeat(64) });
    const result = await buildIsolated({ runners, item: p.item, outDir: out, toolsRoot: TOOLS_ROOT });
    assert.equal(result.ok, true, result.detail);
    assert.equal(result.sha256, p.entry.bundle.sha256);
    assert.notEqual(result.sha256, 'f'.repeat(64));
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('files that no longer match their own registry entry fail the item', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const result = await buildIsolated({
      runners: fakeNode({ tamper: true }),
      item: p.item,
      outDir: out,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_failed');
    assert.equal(fs.existsSync(path.join(out, `${p.item.name}-0.1.0`)), false);
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a missing bundle folder is a failure and never a pass', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const result = await buildIsolated({
      runners: fakeNode({ noFolder: true }),
      item: p.item,
      outDir: out,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_failed');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a control that is not denied fails the item with its name and discards the build', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const probes = Object.fromEntries(CONTROLS.map((name) => [name, 'denied']));
    probes.net_connect = 'allowed';
    const result = await rebuildItem({
      runners: fakeNode({ probes }),
      item: p.item,
      outDir: out,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'isolation_failed');
    assert.match(result.detail ?? '', /net_connect/);
    assert.equal(fs.existsSync(path.join(out, `${p.item.name}-0.1.0`)), false);
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a child that exits non-zero is rebuild_failed with the first line of its error', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const runners = {
      node: async () => ({
        code: 1,
        stdout: '',
        stderr: '(node:1) [PERM0001] SecurityWarning: x\nboom: the build broke\nsecond line\n',
      }),
    };
    const result = await rebuildItem({ runners, item: p.item, outDir: out, toolsRoot: TOOLS_ROOT });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'rebuild_failed');
    assert.equal(result.detail, 'boom: the build broke');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

test('a timeout or an output over the cap reaches the parent as a failed child and never as a pass', async () => {
  const p = await prepared();
  const out = tempDir('rebuild-out-');
  try {
    const slow = await rebuildItem({
      item: p.item,
      outDir: out,
      toolsRoot: TOOLS_ROOT,
      timeoutMs: 1,
    });
    assert.equal(slow.ok, false);
    assert.equal(slow.code, 'rebuild_failed');
    const capped = await rebuildItem({
      runners: { node: (args, options) => defaultRunners.node(args, { ...options, maxBuffer: 10 }) },
      item: p.item,
      outDir: out,
      toolsRoot: TOOLS_ROOT,
    });
    assert.equal(capped.ok, false);
    assert.equal(capped.code, 'rebuild_failed');
  } finally {
    rmTree(out);
    p.dispose();
  }
});

/** Writes the pointer and prepared entry that the fetch step reads, and a fake runner pair. */
function fetchFixture({ headCommit, lockfile = true, packageJson = true } = {}) {
  const root = tempDir('rebuild-fetch-');
  const commit = 'a'.repeat(40);
  const entries = path.join(root, 'entries');
  const preparedDir = path.join(root, 'built');
  writeJson(path.join(entries, 'alpha.json'), {
    format: 1,
    name: 'alpha',
    repository: 'https://github.com/acme/alpha',
    versions: [{ version: '1.0.0', tag: 'v1.0.0', commit }],
  });
  writeJson(path.join(preparedDir, 'alpha-1.0.0.entry.json'), {
    name: 'alpha',
    version: '1.0.0',
    source: { repository: 'https://github.com/acme/alpha', tag: 'v1.0.0', commit },
    bundle: { sha256: 'c'.repeat(64), bytes: 10 },
  });
  const calls = [];
  const runners = {
    git: async (args, options) => {
      calls.push(['git', ...args]);
      if (args[0] === 'checkout') {
        if (packageJson) fs.writeFileSync(path.join(options.cwd, 'package.json'), '{}');
        if (lockfile) fs.writeFileSync(path.join(options.cwd, 'package-lock.json'), '{}');
      }
      return { code: 0, stdout: args[0] === 'rev-parse' ? `${headCommit ?? commit}\n` : '', stderr: '' };
    },
    npm: async (args) => {
      calls.push(['npm', ...args]);
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return { root, entries, preparedDir, runners, calls, out: path.join(root, 'work') };
}

test('fetch writes the plan from prepared entries and installs with scripts off', async () => {
  const f = fetchFixture();
  try {
    const result = await fetchSources({
      entriesDir: f.entries,
      preparedDir: f.preparedDir,
      outDir: f.out,
      runners: f.runners,
    });
    assert.equal(result.code, 0, result.out);
    const plan = JSON.parse(fs.readFileSync(path.join(f.out, 'rebuild-plan.json'), 'utf8'));
    assert.deepEqual(plan.items, [
      {
        name: 'alpha',
        version: '1.0.0',
        sourceDir: path.join('alpha-1.0.0', 'source'),
        expected_sha256: 'c'.repeat(64),
      },
    ]);
    assert.ok(f.calls.some((call) => call[0] === 'git' && call[1] === 'fetch' && call.includes('a'.repeat(40))));
    assert.deepEqual(
      f.calls.find((call) => call[0] === 'npm'),
      ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
    );
  } finally {
    rmTree(f.root);
  }
});

test('fetch refuses a source whose commit differs from the pin and writes no plan', async () => {
  const f = fetchFixture({ headCommit: 'b'.repeat(40) });
  try {
    const result = await fetchSources({
      entriesDir: f.entries,
      preparedDir: f.preparedDir,
      outDir: f.out,
      runners: f.runners,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /fail fetch_failed alpha 1\.0\.0 .*differs from the pinned commit/);
    assert.equal(fs.existsSync(path.join(f.out, 'rebuild-plan.json')), false);
  } finally {
    rmTree(f.root);
  }
});

test('fetch refuses a package without a committed lockfile', async () => {
  const f = fetchFixture({ lockfile: false });
  try {
    const result = await fetchSources({
      entriesDir: f.entries,
      preparedDir: f.preparedDir,
      outDir: f.out,
      runners: f.runners,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /commit your lockfile/);
    assert.equal(
      f.calls.some((call) => call[0] === 'npm'),
      false,
    );
  } finally {
    rmTree(f.root);
  }
});

test('only the runners module starts processes and no rebuild module reads the environment', () => {
  const files = fs
    .readdirSync(srcDir, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.mjs'));
  const starters = files.filter((name) => fs.readFileSync(path.join(srcDir, name), 'utf8').includes('child_process'));
  assert.deepEqual(starters, ['runners.mjs']);
  for (const name of files.filter((file) => file.startsWith(`rebuild${path.sep}`))) {
    assert.equal(fs.readFileSync(path.join(srcDir, name), 'utf8').includes('process.env'), false, name);
  }
});
