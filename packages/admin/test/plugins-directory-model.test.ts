import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewPath } from '../src/pages/plugins/model.ts';
import {
  clearedFilters,
  compatBadge,
  type DirectoryEntry,
  type DirectoryFilters,
  filterEntries,
  noticeOf,
  type RegistryState,
  rowKey,
  rowsFrom,
} from '../src/pages/plugins-directory/model.ts';

function entry(overrides: Partial<DirectoryEntry> = {}): DirectoryEntry {
  return {
    name: 'payment-x',
    version: '1.2.0',
    summary: 'Takes cards',
    type: 'payment',
    license: 'MIT',
    reviewed: true,
    registry_id: 'official',
    registry_kind: 'official',
    capabilities: [],
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
    compat: { ok: true },
    installed: null,
    ...overrides,
  };
}

function state(overrides: Partial<RegistryState> = {}): RegistryState {
  return {
    status: 'ok',
    reason: null,
    index_version: 12,
    fetched_at: '2027-01-10T12:00:00.000Z',
    expires_at: '2027-01-18T00:00:00.000Z',
    ...overrides,
  };
}

test('rowKey joins registry id, name and version', () => {
  assert.equal(rowKey(entry()), 'official::payment-x::1.2.0');
});

test('the same plugin in two registries gets two distinct row keys', () => {
  const a = entry({ registry_id: 'official' });
  const b = entry({ registry_id: 'added-1' });
  assert.notEqual(rowKey(a), rowKey(b));
});

test('rowsFrom marks reviewed and unreviewed trust label keys', () => {
  const rows = rowsFrom([entry({ reviewed: true }), entry({ name: 'ship-y', reviewed: false })], { registryCount: 1 });
  assert.equal(rows[0]?.trustLabelKey, 'plugins.pl_01_text_3');
  assert.equal(rows[1]?.trustLabelKey, 'plugins.pl_01_text_5');
  assert.equal(rows[0]?.trust, 'reviewed');
  assert.equal(rows[1]?.trust, 'unreviewed');
});

test('compatBadge returns compatible when compat.ok is true', () => {
  assert.deepEqual(compatBadge(entry()), { kind: 'compatible', reason: null });
});

test('compatBadge returns incompatible with the server reason as plain text', () => {
  assert.deepEqual(compatBadge(entry({ compat: { ok: false, reason: 'sdk_range_not_supported' } })), {
    kind: 'incompatible',
    reason: 'sdk_range_not_supported',
  });
});

test('rowsFrom builds the Install path only through reviewPath', () => {
  const rows = rowsFrom([entry({ name: 'a/b', version: '1.0.0', registry_id: 'reg/with spaces' })], {
    registryCount: 1,
  });
  assert.equal(
    rows[0]?.installPath,
    reviewPath({ name: 'a/b', version: '1.0.0', registryId: 'reg/with spaces', mode: 'install' }),
  );
});

test('hostile summary with markup stays plain text on the row', () => {
  const rows = rowsFrom([entry({ summary: '<img src=x onerror=alert(1)> & "quoted"' })], { registryCount: 1 });
  assert.equal(rows[0]?.display_summary, '<img src=x onerror=alert(1)> & "quoted"');
  assert.equal(rows[0]?.installPath.startsWith('/platform/plugins/review/'), true);
  assert.equal(rows[0]?.installPath.includes('<'), false);
});

test('hostile name with quotes and javascript scheme stays plain text', () => {
  const rows = rowsFrom([entry({ name: 'javascript:alert(1)', summary: 'javascript:void(0)' })], { registryCount: 1 });
  assert.equal(rows[0]?.display_name, 'javascript:alert(1)');
  assert.equal(rows[0]?.display_summary, 'javascript:void(0)');
  assert.equal(rows[0]?.installPath.includes('javascript:'), false);
});

test('rowsFrom surfaces the installed version marker', () => {
  const rows = rowsFrom([entry({ installed: { version: '1.0.0' } })], { registryCount: 1 });
  assert.equal(rows[0]?.installedVersion, '1.0.0');
});

test('rowsFrom shows the registry name only when more than one registry exists', () => {
  const one = rowsFrom([entry()], { registryCount: 1, registryNames: { official: 'Official' } });
  assert.equal(one[0]?.registryLabel, null);
  const two = rowsFrom([entry()], { registryCount: 2, registryNames: { official: 'Official' } });
  assert.equal(two[0]?.registryLabel, 'Official');
});

test('rowsFrom keeps server order', () => {
  const rows = rowsFrom([entry({ name: 'zeta' }), entry({ name: 'alpha' })], { registryCount: 1 });
  assert.deepEqual(
    rows.map((row) => row.name),
    ['zeta', 'alpha'],
  );
});

test('row display fields are length-cut for overlong registry text', () => {
  const long = 'x'.repeat(500);
  const rows = rowsFrom([entry({ name: long, summary: long, license: long })], { registryCount: 1 });
  assert.ok((rows[0]?.display_name.length ?? 0) <= 200);
  assert.ok((rows[0]?.display_summary.length ?? 0) <= 280);
  assert.ok((rows[0]?.license.length ?? 0) <= 64);
});

test('noticeOf maps ok never unreachable and no_root_key', () => {
  assert.deepEqual(noticeOf(state({ status: 'ok' })), { kind: 'ok' });
  assert.deepEqual(noticeOf(state({ status: 'never' })), { kind: 'checking' });
  assert.deepEqual(noticeOf(state({ status: 'unreachable' })), { kind: 'unreachable' });
  assert.deepEqual(noticeOf(state({ status: 'refused', reason: 'no_root_key' })), { kind: 'no_root_key' });
});

test('noticeOf maps unsigned and bad_format to unverifiable unsigned', () => {
  assert.deepEqual(noticeOf(state({ status: 'refused', reason: 'unsigned' })), {
    kind: 'unverifiable',
    reasonKey: 'unsigned',
    expiresAt: '2027-01-18T00:00:00.000Z',
  });
  assert.deepEqual(noticeOf(state({ status: 'refused', reason: 'bad_format' })), {
    kind: 'unverifiable',
    reasonKey: 'unsigned',
    expiresAt: '2027-01-18T00:00:00.000Z',
  });
});

test('noticeOf maps index_expired and index_older', () => {
  assert.deepEqual(
    noticeOf(state({ status: 'refused', reason: 'index_expired', expires_at: '2027-01-01T00:00:00.000Z' })),
    {
      kind: 'unverifiable',
      reasonKey: 'expired',
      expiresAt: '2027-01-01T00:00:00.000Z',
    },
  );
  assert.deepEqual(noticeOf(state({ status: 'refused', reason: 'index_older' })), {
    kind: 'unverifiable',
    reasonKey: 'older',
    expiresAt: '2027-01-18T00:00:00.000Z',
  });
});

test('noticeOf maps every other refusal reason to unverifiable other', () => {
  const reasons = [
    'unknown_root_key',
    'root_key_not_valid',
    'bad_root_signature',
    'cert_not_yet_valid',
    'cert_expired',
    'bad_index_signature',
    'key_mismatch',
    'index_not_yet_valid',
  ];
  for (const reason of reasons) {
    assert.deepEqual(noticeOf(state({ status: 'refused', reason })), {
      kind: 'unverifiable',
      reasonKey: 'other',
      expiresAt: '2027-01-18T00:00:00.000Z',
    });
  }
});

test('filterEntries searches name and summary case-insensitively', () => {
  const list = [entry({ name: 'Alpha', summary: 'Pays OUT' }), entry({ name: 'Beta', summary: 'ships' })];
  assert.deepEqual(
    filterEntries(list, { search: 'pay', type: 'all', trust: 'all', compat: 'all', registryId: 'all' }).map(
      (item) => item.name,
    ),
    ['Alpha'],
  );
});

test('filterEntries combines type trust compat and registry with AND', () => {
  const list = [
    entry({ name: 'a', type: 'payment', reviewed: true, compat: { ok: true }, registry_id: 'official' }),
    entry({ name: 'b', type: 'payment', reviewed: false, compat: { ok: true }, registry_id: 'official' }),
    entry({ name: 'c', type: 'shipping', reviewed: true, compat: { ok: true }, registry_id: 'official' }),
    entry({
      name: 'd',
      type: 'payment',
      reviewed: true,
      compat: { ok: false, reason: 'x' },
      registry_id: 'official',
    }),
    entry({ name: 'e', type: 'payment', reviewed: true, compat: { ok: true }, registry_id: 'added-1' }),
  ];
  const filters: DirectoryFilters = {
    search: '',
    type: 'payment',
    trust: 'reviewed',
    compat: 'compatible',
    registryId: 'official',
  };
  assert.deepEqual(
    filterEntries(list, filters).map((item) => item.name),
    ['a'],
  );
});

test('filterEntries keeps server order and clearFilters resets every field', () => {
  const list = [entry({ name: 'z' }), entry({ name: 'a' })];
  const filtered = filterEntries(list, {
    search: '',
    type: 'all',
    trust: 'all',
    compat: 'all',
    registryId: 'all',
  });
  assert.deepEqual(
    filtered.map((item) => item.name),
    ['z', 'a'],
  );
  assert.deepEqual(clearedFilters(), {
    search: '',
    type: 'all',
    trust: 'all',
    compat: 'all',
    registryId: 'all',
  });
});

test('filterEntries trust unreviewed picks only unreviewed rows', () => {
  const list = [entry({ name: 'r', reviewed: true }), entry({ name: 'u', reviewed: false })];
  assert.deepEqual(
    filterEntries(list, {
      search: '',
      type: 'all',
      trust: 'unreviewed',
      compat: 'all',
      registryId: 'all',
    }).map((item) => item.name),
    ['u'],
  );
});
