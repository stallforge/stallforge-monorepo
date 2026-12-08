import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createUnreviewedGate } from '../../src/child/gate.mjs';
import { envName } from '../../src/config/index.mjs';
import { checkClock, formatReport, runDoctor } from '../../src/ops/doctor.mjs';
import { assessNode } from '../../src/runtime/node-policy.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSystemStore, prepareSystemStore } from '../../src/store/index.mjs';
import { boot, tempDir } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const skipPerm =
  process.platform === 'win32' || process.getuid?.() === 0
    ? 'not run: needs a non-root user on a platform with file modes'
    : false;
const envFor = (dir, extra = {}) => ({ [envName('DATA_DIR')]: dir, ...extra });
const status = (report, id) => report.checks.find((item) => item.id === id)?.status;
const message = (report, id) => report.checks.find((item) => item.id === id)?.message ?? '';

test('a data folder written by a real kernel passes; the report names the Node version', async (t) => {
  const h = await boot(t);
  const report = await runDoctor({ env: envFor(h.dir), imageDir: null });
  assert.equal(report.exitCode, 0, formatReport(report));
  assert.equal(report.node.version, process.versions.node);
  assert.equal(report.disabled.length, 0);
  const text = formatReport(report);
  assert.ok(text.includes(`${report.node.runtime} ${process.versions.node}`));
  assert.doesNotMatch(text, /process transport is not built/);
  assert.equal(status(report, 'migrations'), 'ok');
  assert.equal(status(report, 'boot-record'), 'ok');
  assert.equal(status(report, 'master-key'), 'ok');
  assert.equal(status(report, 'unreviewed-plugins'), 'ok');
});

test('a folder with no store yet passes with a note, and a bad setting fails with exit code 2 naming the variable', async (t) => {
  const dir = tempDir(t);
  assert.equal((await runDoctor({ env: envFor(dir), imageDir: null })).exitCode, 0);
  const bad = await runDoctor({ env: envFor(dir, { [envName('PORT')]: 'x' }), imageDir: null });
  assert.equal(bad.exitCode, 2);
  assert.ok(message(bad, 'config').includes(envName('PORT')));
});

test('a migration file changed after it ran fails the ledger check and names the step', async (t) => {
  const h = await boot(t);
  await h.stop();
  const store = await openSystemStore({ dataDir: h.dir });
  await store.run('UPDATE schema_migrations SET checksum = ? WHERE namespace = ? AND id = ?', [
    '0'.repeat(64),
    'core',
    '0001',
  ]);
  await store.close();
  const report = await runDoctor({ env: envFor(h.dir), imageDir: null });
  assert.equal(report.exitCode, 1);
  assert.ok(message(report, 'migrations').includes('0001'));
});

test('a listed plugin whose SDK range cannot be met fails and names the plugin; a compatible one passes', async (t) => {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  writePlugin(imageDir, 'old-one', { manifest: { sdk: '^9.0.0' } });
  writePlugin(imageDir, 'good-one');
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify(
      ['old-one', 'good-one'].map((name) => ({
        name,
        dir: path.join(imageDir, name),
        enabled: true,
        trust: 'official',
      })),
    ),
  );
  const report = await runDoctor({ env: envFor(dir), imageDir });
  assert.equal(report.exitCode, 1);
  assert.equal(status(report, 'plugin:old-one'), 'fail');
  assert.ok(message(report, 'plugin:old-one').includes('old-one'));
  assert.equal(status(report, 'plugin:good-one'), 'ok');
});

test('an unwritable data folder fails', { skip: skipPerm }, async (t) => {
  const dir = tempDir(t);
  fs.chmodSync(dir, 0o500);
  try {
    const report = await runDoctor({ env: envFor(dir), imageDir: null });
    assert.equal(status(report, 'data-dir'), 'fail');
    assert.notEqual(report.exitCode, 0);
  } finally {
    // Restore before tempDir's after removes the folder (after hooks run in registration order).
    fs.chmodSync(dir, 0o700);
  }
});

test('doctor explains the unreviewed path on Node 24 and reports the settings-table state on this Node', async (t) => {
  const dir = tempDir(t);
  const node24 = assessNode({ version: '24.15.0', bun: null });
  const stubAudit = { record: async () => {}, recordNow: async () => {} };
  const writeSetting = async (enabled) => {
    const { store } = await prepareSystemStore({ dataDir: dir });
    try {
      const gate = createUnreviewedGate({
        store,
        settings: createSettings({ audit: stubAudit, vault: null }),
      });
      await store.transaction((tx) => gate.write(tx, { enabled, actor: { type: 'system' }, requestId: 'doctor' }));
    } finally {
      await store.close();
    }
  };
  const writeList = (entries) => {
    fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify(entries));
  };

  const empty24 = await runDoctor({ env: envFor(dir), node: node24, imageDir: null });
  assert.equal(status(empty24, 'unreviewed-plugins'), 'ok');
  assert.match(message(empty24, 'unreviewed-plugins'), /Node 24\.15\.0/);
  assert.ok(empty24.disabled.some((item) => item.feature.includes('child-process')));
  assert.match(formatReport(empty24), /disabled: child-process/);
  assert.doesNotMatch(formatReport(empty24), /process transport is not built/);

  const imageDir = tempDir(t);
  writePlugin(imageDir, 'wild', { manifest: { type: 'example', capabilities: [] } });
  const wildEntry = [{ name: 'wild', dir: path.join(imageDir, 'wild'), enabled: true, trust: 'unreviewed' }];
  writeList(wildEntry);
  const listed24 = await runDoctor({ env: envFor(dir), node: node24, imageDir });
  assert.equal(status(listed24, 'unreviewed-plugins'), 'fail');
  assert.match(message(listed24, 'unreviewed-plugins'), /wild/);
  assert.equal(listed24.exitCode, 1);

  writeList([]);
  await writeSetting(true);
  const settingOnEmpty24 = await runDoctor({ env: envFor(dir), node: node24, imageDir: null });
  assert.equal(status(settingOnEmpty24, 'unreviewed-plugins'), 'warn');
  assert.match(message(settingOnEmpty24, 'unreviewed-plugins'), /setting is on and has no effect/);

  const onThisNode = await runDoctor({ env: envFor(dir), imageDir: null });
  assert.equal(status(onThisNode, 'unreviewed-plugins'), 'ok');
  assert.match(message(onThisNode, 'unreviewed-plugins'), /allowed/);
  assert.equal(onThisNode.disabled.length, 0);

  writeList(wildEntry);
  await writeSetting(false);
  const warnListed = await runDoctor({ env: envFor(dir), imageDir });
  assert.equal(status(warnListed, 'unreviewed-plugins'), 'warn');
  assert.match(message(warnListed, 'unreviewed-plugins'), /wild/);
});

test('the clock check reads the two clocks: agreement is ok, a wall clock step fails', async () => {
  let wall = 1000;
  let mono = 0;
  const wait = async (ms) => {
    wall += ms;
    mono += ms;
  };
  assert.equal((await checkClock({ wall: () => wall, mono: () => mono, wait })).status, 'ok');
  const stepped = async (ms) => {
    wall += ms + 5000;
    mono += ms;
  };
  assert.equal((await checkClock({ wall: () => wall, mono: () => mono, wait: stepped })).status, 'fail');
});

test('the command in a real process exits 0 on a good folder, non-zero on a bad one, and prints no secret', async (t) => {
  const h = await boot(t);
  await h.stop();
  const secretKey = fs.readFileSync(path.join(h.dir, 'master.key'), 'utf8').trim().split(':')[1];
  const run = (env) =>
    spawnSync(process.execPath, [path.join(root, 'src/main.mjs'), 'doctor'], {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    });
  const good = run(envFor(h.dir));
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.ok(good.stdout.includes(process.versions.node));
  assert.ok(!good.stdout.includes(secretKey) && !good.stderr.includes(secretKey));
  const bad = run(envFor(h.dir, { [envName('PORT')]: '0' }));
  assert.notEqual(bad.status, 0);
});
