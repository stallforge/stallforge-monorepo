import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  canDeactivate,
  filterUsers,
  mfaChip,
  readOnlyActions,
  roleChips,
  sortUsers,
  type UserRow,
} from '../src/pages/users/model.ts';

const user = (id: string, extra: Partial<UserRow> = {}): UserRow => ({
  id,
  type: 'staff',
  display_name: id,
  email: `${id}@example.test`,
  status: 'active',
  roles: [],
  last_sign_in_at: null,
  sessions: 0,
  ...extra,
});

test('mfa chip follows the server state', () => {
  assert.equal(mfaChip(user('a', { mfa: { enrolled: true, required: false, state: 'on' } })), 'enabled');
  assert.equal(
    mfaChip(user('a', { mfa: { enrolled: false, required: true, state: 'required_not_set_up' } })),
    'required_not_enrolled',
  );
  assert.equal(mfaChip(user('a')), 'off');
});

test('role chips collapse into an overflow count', () => {
  const roles = ['Admin', 'Support', 'Billing'].map((n) => ({
    assignment_id: n,
    role_id: n,
    role_name: n,
    scope: 'platform',
    narrowing: null,
  }));
  assert.deepEqual(roleChips(user('a', { roles }), 2), { shown: ['Admin', 'Billing'], overflow: 1 });
});

test('own account cannot be deactivated', () => {
  assert.deepEqual(canDeactivate(user('me'), { id: 'me' }), { ok: false, reason: 'self' });
  assert.equal(canDeactivate(user('you'), { id: 'me' }).ok, true);
});

test('search is case insensitive over name and email and the role filter narrows it', () => {
  const rows = [
    user('Ana', {
      email: 'ANA@example.test',
      roles: [{ assignment_id: '1', role_id: 'r1', role_name: 'Admin', scope: 'platform', narrowing: null }],
    }),
    user('Bo'),
  ];
  assert.deepEqual(
    filterUsers(rows, { query: 'ana' }).map((u) => u.id),
    ['Ana'],
  );
  assert.deepEqual(
    filterUsers(rows, { roleId: 'r1' }).map((u) => u.id),
    ['Ana'],
  );
});

test('status filter keeps only matching rows', () => {
  const rows = [user('a'), user('b', { status: 'disabled' })];
  assert.deepEqual(
    filterUsers(rows, { status: 'disabled' }).map((u) => u.id),
    ['b'],
  );
});

test('empty query returns all', () => {
  const rows = [user('a'), user('b')];
  assert.equal(filterUsers(rows, {}).length, 2);
});

test('accented names sort with Intl.Collator', () => {
  const rows = [user('Ömer', { display_name: 'Ömer' }), user('Anna', { display_name: 'Anna' })];
  assert.deepEqual(
    sortUsers(rows, 'display_name', 'asc').map((u) => u.display_name),
    ['Anna', 'Ömer'],
  );
});

test('a user with no mfa field reads as off', () => {
  assert.equal(mfaChip(user('a', { mfa: undefined })), 'off');
});

test('a duplicate role name counts once', () => {
  const roles = [
    { assignment_id: '1', role_id: 'a', role_name: 'Admin', scope: 'platform', narrowing: null },
    { assignment_id: '2', role_id: 'b', role_name: 'Admin', scope: 't1', narrowing: null },
  ];
  assert.deepEqual(roleChips(user('a', { roles }), 2), { shown: ['Admin'], overflow: 0 });
});

test('readOnlyActions follows actor:write', () => {
  assert.equal(
    readOnlyActions((p) => p === 'actor:write'),
    false,
  );
  assert.equal(
    readOnlyActions(() => false),
    true,
  );
});

test('the one-time password component touches no storage, router or announcer', () => {
  const source = fs.readFileSync(new URL('../src/pages/users/one-time-password.tsx', import.meta.url), 'utf8');
  for (const word of [
    'localStorage',
    'sessionStorage',
    'useRouter',
    'navigate',
    'announce',
    'history',
    'location',
    'console',
  ]) {
    assert.equal(source.includes(word), false, word);
  }
});
