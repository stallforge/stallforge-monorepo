import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addedMigrations,
  checkCaps,
  lintSql,
  lintTree,
  previousTag,
  runN1,
  statementsOf,
} from '../../tools/check-n1.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function scratchRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n1-repo-'));
  const git = (args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git(['init']);
  git(['config', 'user.email', 'n1@example.test']);
  git(['config', 'user.name', 'n1']);
  fs.mkdirSync(path.join(dir, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'migrations', '0001_init.sql'), 'CREATE TABLE t (id TEXT);\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  git(['tag', 'v0.0.1']);
  return { dir, git };
}

test('tracer: nullable add against a previous tag that predates the check passes', () => {
  const { dir, git } = scratchRepo();
  fs.writeFileSync(path.join(dir, 'migrations', '0002_add.sql'), 'ALTER TABLE t ADD COLUMN note TEXT;\n');
  git(['add', '.']);
  git(['commit', '-m', 'add']);
  const tree = lintTree({ root: dir, tag: 'v0.0.1' });
  assert.deepEqual(tree.findings, []);
  const result = runN1({ root: dir, tag: 'v0.0.1', env: {} });
  assert.equal(result.status, 'pass');
  assert.match(result.skipped_reason, /predates the check/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('each unsafe rule fires and safe forms do not', () => {
  const cases = [
    ['DROP TABLE t', 'drop'],
    ['ALTER TABLE t DROP COLUMN note', 'drop'],
    ['ALTER TABLE t DROP CONSTRAINT c', 'drop'],
    ['ALTER TABLE t RENAME COLUMN a TO b', 'rename'],
    ['ALTER TABLE t RENAME TO u', 'rename'],
    ['ALTER TABLE t ALTER COLUMN note SET NOT NULL', 'not_null_no_default'],
    ['ALTER TABLE t ADD COLUMN note TEXT NOT NULL', 'not_null_no_default'],
  ];
  for (const [sql, rule] of cases) {
    const found = lintSql(`${sql};`);
    assert.ok(
      found.some((f) => f.rule === rule),
      sql,
    );
  }
  for (const sql of [
    "ALTER TABLE t ADD COLUMN note TEXT DEFAULT ''",
    'ALTER TABLE t ADD COLUMN note TEXT',
    'CREATE TABLE t (id TEXT)',
    'CREATE INDEX i ON t (id)',
  ]) {
    assert.deepEqual(lintSql(`${sql};`), []);
  }
});

test('contract markers and comments', () => {
  const good = lintSql('-- contract-step: migrations/0001_init.sql\nDROP TABLE t;\n', {
    markerOk: (p) => p === 'migrations/0001_init.sql',
  });
  assert.deepEqual(good, []);
  const bad = lintSql('-- contract-step: migrations/missing.sql\nDROP TABLE t;\n', {
    markerOk: () => false,
  });
  assert.ok(bad.some((f) => f.rule === 'bad_contract_marker'));
  assert.deepEqual(lintSql("-- DROP TABLE t\nSELECT 'drop table t';"), []);
  assert.ok(statementsOf('ALTER TABLE t ADD COLUMN a TEXT, ADD COLUMN b TEXT NOT NULL').length >= 1);
});

test('previousTag and addedMigrations', () => {
  const { dir, git } = scratchRepo();
  assert.equal(previousTag(dir), null);
  fs.writeFileSync(path.join(dir, 'migrations', '0002_add.sql'), 'ALTER TABLE t ADD COLUMN note TEXT;\n');
  git(['add', '.']);
  git(['commit', '-m', 'add']);
  git(['tag', 'v0.0.2']);
  fs.writeFileSync(path.join(dir, 'migrations', '0003_more.sql'), 'ALTER TABLE t ADD COLUMN x TEXT;\n');
  assert.deepEqual(addedMigrations(dir, 'v0.0.2'), ['migrations/0003_more.sql']);
  assert.deepEqual(addedMigrations(dir, null), []);
  // version order: 0.10 after 0.9
  git(['tag', 'v0.9.0']);
  git(['tag', 'v0.10.0']);
  const tags = spawnSync('git', ['-C', dir, 'tag', '--list', 'v[0-9]*', '--sort=-v:refname'], {
    encoding: 'utf8',
  }).stdout;
  assert.ok(tags.indexOf('v0.10.0') < tags.indexOf('v0.9.0'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('checkCaps flags out-of-range timeouts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-'));
  const low = path.join(dir, 'low.json');
  const high = path.join(dir, 'high.json');
  const ok = path.join(dir, 'ok.json');
  fs.writeFileSync(low, JSON.stringify({ lock_timeout_ms: 50 }));
  fs.writeFileSync(high, JSON.stringify({ lock_timeout_ms: 60000 }));
  fs.writeFileSync(ok, JSON.stringify({ lock_timeout_ms: 5000 }));
  const rows = checkCaps([low, high, ok, path.join(dir, 'missing')]);
  assert.equal(rows.find((r) => r.file === low)?.ok, false);
  assert.equal(rows.find((r) => r.file === high)?.ok, false);
  assert.equal(rows.find((r) => r.file === ok)?.ok, true);
  assert.equal(rows.find((r) => r.not_found)?.not_found, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check-n1 lint on this repository exits 0', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'tools/check-n1.mjs'), 'lint'], {
    encoding: 'utf8',
    cwd: root,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check-n1 lint: (pass|no previous tag)/);
});

test('read-path suite selects tables created by core migrations', () => {
  const text = fs.readFileSync(path.join(root, 'test/readpath/read-path.test.mjs'), 'utf8');
  const tables = [...text.matchAll(/\bFROM\s+([a-z_][a-z0-9_]*)/gi)].map((m) => m[1]);
  assert.ok(tables.length > 0);
  const created = new Set();
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.sql')) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi))
          created.add(m[1]);
      }
    }
  };
  walk(path.join(root, 'migrations', 'core'));
  for (const table of tables) {
    assert.ok(created.has(table), `read-path references ${table}, which core migrations do not create`);
  }
});
