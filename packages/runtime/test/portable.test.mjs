// UNTESTED DRAFT
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCoreMigrations } from '../src/store/migrate.mjs';
import { findDialectProblems } from '../src/store/portable.mjs';

const GOOD = `-- comments and 'strings' are ignored: PRAGMA REAL
CREATE TABLE t (
  id TEXT PRIMARY KEY,
  amount BIGINT NOT NULL,
  flag INTEGER NOT NULL,
  note TEXT,
  CHECK (flag IN (0, 1)),
  UNIQUE (note)
);
CREATE INDEX t_note ON t (note);
INSERT INTO t (id, amount, flag, note) VALUES ('REAL', 1, 0, 'INSERT OR IGNORE');
`;

test('portable SQL passes, and words inside comments and strings do not count', () => {
  assert.deepEqual(findDialectProblems(GOOD), []);
});

for (const [sql, token] of [
  ['CREATE TABLE t (\n  id INTEGER PRIMARY KEY AUTOINCREMENT\n);', 'AUTOINCREMENT'],
  ['INSERT OR IGNORE INTO t (id) VALUES (1);', 'INSERT OR'],
  ['REPLACE INTO t (id) VALUES (1);', 'REPLACE INTO'],
  ['INSERT INTO t (id) VALUES (1) ON CONFLICT (id) DO NOTHING;', 'ON CONFLICT'],
  ['CREATE TABLE t (\n  id TEXT PRIMARY KEY\n) WITHOUT ROWID;', 'WITHOUT ROWID'],
  ['PRAGMA user_version = 2;', 'PRAGMA'],
  ["SELECT datetime('now');", 'datetime'],
  ["SELECT json_extract(x, '$.a');", 'json_extract'],
  ['SELECT x -> 1;', '->'],
  ['CREATE TABLE t (\n  at TEXT DEFAULT CURRENT_TIMESTAMP\n);', 'CURRENT_TIMESTAMP'],
  ['CREATE TABLE t (\n  price REAL NOT NULL\n);', 'REAL'],
  ['CREATE TABLE t (\n  data BLOB\n);', 'BLOB'],
  ['CREATE TABLE t (\n  ok BOOLEAN\n);', 'BOOLEAN'],
  ['BEGIN;', 'BEGIN'],
  ['COMMIT;', 'COMMIT'],
  ['CREATE TEMP TABLE t (\n  id TEXT\n);', 'TEMP'],
]) {
  test(`${token} is refused`, () => {
    const problems = findDialectProblems(sql);
    assert.ok(problems.length > 0, sql);
    assert.ok(problems.join(' ').includes(token), problems.join(' '));
  });
}

test('other column types and lines that cannot be read are named', () => {
  assert.match(
    findDialectProblems('CREATE TABLE t (\n  a TEXT,\n  b VARCHAR\n);').join(' '),
    /column b has type VARCHAR/,
  );
  assert.match(
    findDialectProblems('CREATE TABLE t (\n  a TEXT, b TEXT\n);').join(' '),
    /one column or constraint per line|column a/,
  );
});

test('every core migration in the repository is portable', () => {
  for (const step of loadCoreMigrations().steps) assert.deepEqual(findDialectProblems(step.sql), [], step.id);
});
