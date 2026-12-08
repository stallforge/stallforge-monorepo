import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type AuditFilters,
  beforeAfterRows,
  buildAuditQuery,
  CUT,
  cutValue,
  validateFilters,
} from '../src/pages/audit/model.ts';

const empty: AuditFilters = { actor: '', action: '', target: '', from: '', to: '' };

test('validateFilters accepts an empty filter set', () => {
  assert.deepEqual(validateFilters(empty), []);
});

test('validateFilters rejects a bad date', () => {
  assert.ok(validateFilters({ ...empty, from: '2026-13-01' }).includes('bad_date'));
  assert.ok(validateFilters({ ...empty, to: 'not-a-date' }).includes('bad_date'));
});

test('validateFilters rejects an inverted range', () => {
  assert.deepEqual(validateFilters({ ...empty, from: '2026-12-08', to: '2026-12-01' }), ['range_inverted']);
});

test('validateFilters rejects oversized text fields', () => {
  assert.ok(validateFilters({ ...empty, actor: 'x'.repeat(201) }).includes('too_long'));
});

test('buildAuditQuery returns null for an inverted range', () => {
  assert.equal(buildAuditQuery({ ...empty, from: '2026-12-08', to: '2026-12-01' }, null), null);
});

test('buildAuditQuery uses actor_id and action_prefix and caps at 100', () => {
  const url = buildAuditQuery({ ...empty, actor: 'u1', action: 'role.' }, 'c1', 200);
  assert.ok(url);
  assert.match(url!, /actor_id=u1/);
  assert.match(url!, /action_prefix=role\./);
  assert.match(url!, /limit=100/);
  assert.match(url!, /before=c1/);
});

test('buildAuditQuery expands from and to to full-day UTC bounds', () => {
  const url = buildAuditQuery({ ...empty, from: '2026-01-01', to: '2026-01-02' }, null)!;
  assert.match(url, /from=2026-01-01T00%3A00%3A00\.000Z/);
  assert.match(url, /to=2026-01-02T23%3A59%3A59\.999Z/);
});

test('cutValue truncates over the limit until expanded', () => {
  const long = 'a'.repeat(CUT + 10);
  assert.deepEqual(cutValue(long, false), { text: 'a'.repeat(CUT), cut: true });
  assert.deepEqual(cutValue(long, true), { text: long, cut: false });
});

test('beforeAfterRows merges keys from before and after only', () => {
  assert.deepEqual(beforeAfterRows({ before: { name: 'A' }, after: { name: 'B', desc: 'x' } }), [
    { field: 'desc', before: null, after: 'x' },
    { field: 'name', before: 'A', after: 'B' },
  ]);
});

test('beforeAfterRows ignores non-objects', () => {
  assert.deepEqual(beforeAfterRows(null), []);
  assert.deepEqual(beforeAfterRows('x'), []);
});
