import assert from 'node:assert/strict';
import test from 'node:test';
import type { Catalog, RoleInput } from '../src/pages/roles/matrix.ts';
import {
  applyRefusal,
  buildMatrix,
  cellOf,
  diffToUpdate,
  dirty,
  selfLockout,
  toggle,
} from '../src/pages/roles/matrix.ts';

const catalog: Catalog = {
  owners: [
    { owner: 'orders', resources: [{ resource: 'order', operations: ['read', 'update', 'refund'] }] },
    {
      owner: 'core',
      resources: [
        { resource: 'role', operations: ['read', 'write'] },
        { resource: 'plugin', operations: ['read', 'install'] },
      ],
    },
  ],
};
const role = (id: string, policies: string[], extra: Partial<RoleInput> = {}): RoleInput => ({
  id,
  name: id,
  description: '',
  is_system: false,
  policies,
  ...extra,
});
const platformOnly = new Set(['plugin:install']);

test('groups put core first and sort the rest by name', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', [])] });
  assert.deepEqual(
    m.groups.map((g) => g.owner),
    ['core', 'orders'],
  );
  assert.deepEqual(
    m.groups[0]!.rows.map((r) => r.resource),
    ['plugin', 'role'],
  );
});

test('a platform-only cell is locked for a member without the right', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', [])], platformOnly });
  assert.equal(cellOf(m, 'a', 'plugin', 'install').locked, 'platform_only');
  assert.equal(toggle(m, 'a', 'plugin:install'), m);
});

test('the same cell toggles when the member may edit platform-only policies', () => {
  const m = buildMatrix({
    policies: catalog,
    roles: [role('a', [])],
    platformOnly,
    canEditPlatformOnly: true,
  });
  assert.deepEqual(toggle(m, 'a', 'plugin:install').edited['a'], ['plugin:install']);
});

test('toggle returns a new matrix and leaves the input untouched', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', ['order:read'])] });
  const n = toggle(m, 'a', 'order:update');
  assert.notEqual(n, m);
  assert.deepEqual(m.edited['a'], ['order:read']);
  assert.deepEqual(n.edited['a'], ['order:read', 'order:update']);
});

test('turning one operation off a resource wildcard expands the wildcard', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', ['order:*'])] });
  assert.equal(cellOf(m, 'a', 'order', 'refund').viaWildcard, true);
  const n = toggle(m, 'a', 'order:refund');
  assert.deepEqual(n.edited['a'], ['order:read', 'order:update']);
});

test('dirty lists additions and removals against the loaded policies', () => {
  const m = toggle(
    toggle(buildMatrix({ policies: catalog, roles: [role('a', ['order:read'])] }), 'a', 'order:read'),
    'a',
    'order:refund',
  );
  assert.deepEqual(dirty(m, 'a'), { added: ['order:refund'], removed: ['order:read'] });
});

test('diffToUpdate sorts, dedupes and trims, and sends no version when the role has none', () => {
  const body = diffToUpdate(role('a', []), {
    name: ' Support ',
    policies: ['order:update', 'order:read', 'order:read'],
  });
  assert.deepEqual(body, { name: 'Support', description: '', policies: ['order:read', 'order:update'] });
});

test('selfLockout is true when the only role that grants role:write loses it', () => {
  const m = toggle(
    buildMatrix({ policies: catalog, roles: [role('me', ['role:read', 'role:write'])] }),
    'me',
    'role:write',
  );
  assert.deepEqual(selfLockout(m, { roleIds: ['me'] }, ['role:read', 'role:write']), {
    lockedOut: true,
    missing: ['role:write'],
  });
});

test('selfLockout is false when another held role still grants the permission', () => {
  const m = toggle(
    buildMatrix({
      policies: catalog,
      roles: [role('me', ['role:read']), role('other', ['role:*'])],
    }),
    'me',
    'role:read',
  );
  assert.equal(selfLockout(m, { roleIds: ['me', 'other'] }, ['role:read', 'role:write']).lockedOut, false);
});

test('a server platform-only refusal lands on the named cell', () => {
  const m = buildMatrix({
    policies: catalog,
    roles: [role('a', [])],
    platformOnly,
    canEditPlatformOnly: true,
  });
  const n = applyRefusal(toggle(m, 'a', 'plugin:install'), 'a', {
    code: 'conflict',
    message: 'plugin:install can only be held at platform scope',
  });
  assert.match(cellOf(n, 'a', 'plugin', 'install').error ?? '', /platform scope/);
});

test('a plugin owner with no resources yields a group with no rows', () => {
  const empty: Catalog = { owners: [{ owner: 'lonely', resources: [] }, ...catalog.owners] };
  const m = buildMatrix({ policies: empty, roles: [role('a', [])] });
  assert.deepEqual(m.groups.find((g) => g.owner === 'lonely')?.rows, []);
});

test('an unknown stored policy is kept in edited and never dropped by a toggle', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', ['custom:thing', 'order:read'])] });
  const n = toggle(m, 'a', 'order:update');
  assert.ok(n.edited['a']!.includes('custom:thing'));
  assert.deepEqual(n.edited['a'], ['custom:thing', 'order:read', 'order:update']);
});

test('the system role cells are locked with system_role', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('su', ['*:*'], { is_system: true })] });
  assert.equal(cellOf(m, 'su', 'role', 'write').locked, 'system_role');
  assert.equal(toggle(m, 'su', 'role:write'), m);
});

test('readOnly locks every cell', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', [])], readOnly: true });
  assert.equal(cellOf(m, 'a', 'order', 'read').locked, 'read_only');
  assert.equal(toggle(m, 'a', 'order:read'), m);
});

test('toggling the same cell twice returns to a clean dirty', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', ['order:read'])] });
  const twice = toggle(toggle(m, 'a', 'order:update'), 'a', 'order:update');
  assert.deepEqual(dirty(twice, 'a'), { added: [], removed: [] });
});

test('*:* expands into every catalog resource when one cell is turned off', () => {
  const m = buildMatrix({ policies: catalog, roles: [role('a', ['*:*'])] });
  assert.equal(cellOf(m, 'a', 'order', 'refund').viaWildcard, true);
  const n = toggle(m, 'a', 'order:refund');
  assert.equal(n.edited['a']!.includes('*:*'), false);
  assert.equal(n.edited['a']!.includes('order:refund'), false);
  assert.ok(n.edited['a']!.includes('order:read'));
  assert.ok(n.edited['a']!.includes('role:write'));
  assert.ok(n.edited['a']!.includes('plugin:install'));
});
