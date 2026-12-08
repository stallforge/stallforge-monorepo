import assert from 'node:assert/strict';
import test from 'node:test';
import { buildList, countParams, type GroupEntry, paletteEntries, readGroups } from '../src/pages/settings/list.ts';

const E = (owner: string, title: string, extra: Partial<GroupEntry> = {}): GroupEntry => ({
  owner,
  title,
  source: 'schema',
  ...extra,
});
const ENTRIES = [
  E('stripe', 'Stripe payments'),
  E('core', 'Platform', { source: 'core' }),
  E('acme', 'Acme shipping', { attention: true }),
  E('zeta', 'Zeta tax'),
  E('bank', 'Bank transfer', { attention: true }),
];
const ids = (f: Parameters<typeof buildList>[1]) => buildList(ENTRIES, f).map((e) => e.owner);

test('platform settings come first, then groups that need attention, then the rest alphabetically', () =>
  assert.deepEqual(ids({ query: '', status: 'all' }), ['core', 'acme', 'bank', 'stripe', 'zeta']));
test('the status filter keeps only groups that need attention', () =>
  assert.deepEqual(ids({ query: '', status: 'attention' }), ['acme', 'bank']));
test('search matches a title prefix or a word prefix, ignoring case and accents', () => {
  assert.deepEqual(ids({ query: 'STR', status: 'all' }), ['stripe']);
  assert.deepEqual(ids({ query: 'payments', status: 'all' }), ['stripe']);
  assert.deepEqual(buildList([E('café', 'Café menu')], { query: 'cafe', status: 'all' }).length, 1);
});
test('search also matches the plugin name', () => assert.deepEqual(ids({ query: 'zet', status: 'all' }), ['zeta']));
test('search and status combine', () => assert.deepEqual(ids({ query: 'b', status: 'attention' }), ['bank']));
test('no match gives an empty list', () => assert.deepEqual(ids({ query: 'nothing', status: 'all' }), []));
test('an empty list stays empty', () => assert.deepEqual(buildList([], { query: '', status: 'all' }), []));
test('numbers in titles sort naturally', () =>
  assert.deepEqual(
    buildList([E('b', 'Group 10'), E('a', 'Group 2')], { query: '', status: 'all' }).map((e) => e.owner),
    ['a', 'b'],
  ));
test('the count line passes a count so the plural key can pick one or other', () =>
  assert.deepEqual(countParams(3), { count: 3 }));
test('readGroups keeps groups with a form, drops source none and bad entries, and carries optional status', () => {
  const groups = readGroups(
    {
      groups: [
        { owner: 'core', title_key: 'settings.group.platform', source: 'core' },
        {
          owner: 'acme',
          title_key: 'acme.settings.title',
          source: 'schema',
          attention: true,
          changed_at: '2026-12-01T10:00:00.000Z',
        },
        { owner: 'none-plugin', title_key: 'x', source: 'none' },
        { owner: '', title_key: 'x', source: 'schema' },
        'junk',
        null,
        { source: 'schema' },
        { owner: 'broken', title_key: 'b', source: 'schema', error: 'Schema refused: remote reference.' },
      ],
    },
    (key, owner) => key || owner,
  );
  assert.deepEqual(
    groups.map((g) => g.owner),
    ['core', 'acme', 'broken'],
  );
  assert.equal(groups[1]!.attention, true);
  assert.equal(groups[1]!.changedAt, '2026-12-01T10:00:00.000Z');
  assert.equal(groups[2]!.error, 'Schema refused: remote reference.');
  assert.deepEqual(
    readGroups('html', (k) => k),
    [],
  );
});
test('the palette gets one entry per plugin form, only for a member who may read settings, and none for a broken group', () => {
  const entries = [...ENTRIES, E('broken', 'Broken', { error: 'x' })];
  const label = (t: string) => `Settings for ${t}`;
  assert.deepEqual(paletteEntries(entries, false, label), []);
  const hit = paletteEntries(entries, true, label);
  assert.ok(!hit.some((h) => h.id === 'settings.core' || h.id === 'settings.broken'));
  assert.equal(hit.find((h) => h.id === 'settings.acme')!.route, '/platform/settings/acme');
  assert.equal(hit.find((h) => h.id === 'settings.acme')!.label, 'Settings for Acme shipping');
});
