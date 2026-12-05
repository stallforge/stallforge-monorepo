import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { envName } from '../../src/config/index.mjs';
import { checkClock, formatReport, runDoctor } from '../../src/ops/doctor.mjs';
import { openSystemStore } from '../../src/store/index.mjs';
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

test('a data folder written by a real kernel passes; the report names the Node version and the disabled path', async (t) => {
  const h = await boot(t);
  const report = await runDoctor({ env: envFor(h.dir), imageDir: null });
  assert.equal(report.exitCode, 0, formatReport(report));
  assert.equal(report.node.version, process.versions.node);
  assert.ok(report.disabled.some((item) => item.feature.includes('child-process')));
  const text = formatReport(report);
  assert.ok(
    text.includes(`${report.node.runtime} ${process.versions.node}`) && text.includes('disabled: child-process'),
  );
  assert.equal(status(report, 'migrations'), 'ok');
  assert.equal(status(report, 'boot-record'), 'ok');
  assert.equal(status(report, 'master-key'), 'ok');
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

test('the unreviewed-plugins setting makes doctor fail and false does not', async (t) => {
  const dir = tempDir(t);
  const on = await runDoctor({ env: envFor(dir, { [envName('ALLOW_UNREVIEWED_PLUGINS')]: 'true' }), imageDir: null });
  assert.equal(status(on, 'allow-unreviewed-plugins'), 'fail');
  assert.equal(on.exitCode, 1);
  assert.equal(
    (await runDoctor({ env: envFor(dir, { [envName('ALLOW_UNREVIEWED_PLUGINS')]: 'false' }), imageDir: null }))
      .exitCode,
    0,
  );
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
