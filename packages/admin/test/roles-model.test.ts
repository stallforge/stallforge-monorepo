import assert from 'node:assert/strict';
import test from 'node:test';
import { canDelete, filterRoles, mfaState, type RoleRow, sortRoles } from '../src/pages/roles/model.ts';

const row = (id: string, extra: Partial<RoleRow> = {}): RoleRow => ({
  id,
  name: id,
  description: '',
  is_system: false,
  policies: [],
  user_count: 0,
  ...extra,
});

test('sortRoles by name respects Intl.Collator', () => {
  const rows = [row('zeta'), row('Alpha'), row('beta')];
  assert.deepEqual(
    sortRoles(rows, 'name', 'asc').map((r) => r.name),
    ['Alpha', 'beta', 'zeta'],
  );
});

test('sortRoles by user_count uses name as tiebreaker', () => {
  const rows = [row('b', { user_count: 2 }), row('a', { user_count: 2 }), row('c', { user_count: 1 })];
  assert.deepEqual(
    sortRoles(rows, 'user_count', 'desc').map((r) => r.id),
    ['a', 'b', 'c'],
  );
});

test('filterRoles is case insensitive on the name', () => {
  const rows = [row('Support'), row('Billing')];
  assert.deepEqual(
    filterRoles(rows, 'sup').map((r) => r.id),
    ['Support'],
  );
  assert.deepEqual(
    filterRoles(rows, '  ').map((r) => r.id),
    ['Support', 'Billing'],
  );
});

test('mfaState follows require_mfa', () => {
  assert.equal(mfaState(row('a', { require_mfa: true })), 'required');
  assert.equal(mfaState(row('a')), 'optional');
});

test('canDelete refuses system roles and roles with holders', () => {
  assert.equal(canDelete(row('a')), true);
  assert.equal(canDelete(row('a', { is_system: true })), false);
  assert.equal(canDelete(row('a', { user_count: 1 })), false);
});
