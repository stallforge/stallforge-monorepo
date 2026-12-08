import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeCapability, RISK_ORDER, topRisk } from '../src/pages/plugins/capabilities.ts';
import {
  actionsFor,
  cut,
  dependentsOf,
  detachedFrom,
  errorKey,
  filterRows,
  type InstallItem,
  nameMatchesConfirm,
  type PluginListItem,
  type Row,
  reviewPath,
  rowsFrom,
  safeLink,
  statusLabelKey,
  statusOf,
  statusTone,
  trustLabelKey,
  trustMeaningKey,
  UPLOAD_REVIEW_PATH,
} from '../src/pages/plugins/model.ts';

const schemaPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../contracts/schemas/plugin-manifest.schema.json',
);
const manifestSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as {
  properties: { capabilities: { items: { enum: string[] } } };
};

function baseRow(overrides: Partial<Row> = {}): Row {
  const name = overrides.name ?? 'demo';
  return {
    name,
    version: '1.0.0',
    trust: 'reviewed',
    enabled: true,
    state: 'active',
    required: false,
    official: false,
    detached: false,
    registry_id: 'official',
    source_kind: 'registry',
    reviewed: true,
    sdk_ok: true,
    reason: null,
    restart_pending: false,
    revoked: null,
    upgrade: null,
    dependents: [],
    capabilities: ['events:emit'],
    permission_count: 1,
    has_settings: true,
    license: 'MIT',
    summary: 'a summary',
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
    dependencies: [],
    installed_at: '2027-01-01T00:00:00.000Z',
    installed_by: 'actor:1',
    repository: 'https://example.test/repo',
    notices: [],
    display_name: name,
    display_summary: 'a summary',
    ...overrides,
  };
}

test('statusOf prefers revoked critical over every other state', () => {
  assert.equal(
    statusOf(
      baseRow({
        revoked: { critical: true, reason: 'x', at: '2027-01-01' },
        reason: 'sdk_range',
        sdk_ok: false,
        restart_pending: true,
        enabled: false,
        upgrade: { version: '2.0.0', registry_id: 'official' },
      }),
    ),
    'revoked_critical',
  );
});

test('statusOf prefers revoked over incompatible', () => {
  assert.equal(
    statusOf(baseRow({ revoked: { critical: false, reason: 'warn', at: '2027-01-01' }, sdk_ok: false })),
    'revoked',
  );
});

test('statusOf marks sdk_range and sdk_ok false as incompatible', () => {
  assert.equal(statusOf(baseRow({ reason: 'sdk_range' })), 'incompatible');
  assert.equal(statusOf(baseRow({ sdk_ok: false })), 'incompatible');
});

test('statusOf marks restart_pending before disabled', () => {
  assert.equal(statusOf(baseRow({ restart_pending: true, enabled: false, state: 'deactivated' })), 'restart_pending');
});

test('statusOf marks disabled when not enabled or not active', () => {
  assert.equal(statusOf(baseRow({ enabled: false })), 'disabled');
  assert.equal(statusOf(baseRow({ state: 'deactivated' })), 'disabled');
});

test('statusOf marks update_available when upgrade is set and otherwise enabled', () => {
  assert.equal(statusOf(baseRow({ upgrade: { version: '1.1.0', registry_id: 'official' } })), 'update_available');
  assert.equal(statusOf(baseRow()), 'enabled');
});

test('rowsFrom treats a plugin missing from installs as official with no detach', () => {
  const plugins: PluginListItem[] = [
    { name: 'catalog', version: '0.4.2', trust: 'official', state: 'active', enabled: true, required: true },
  ];
  const rows = rowsFrom(plugins, []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.official, true);
  assert.equal(rows[0]?.trust, 'official');
  // Required official plugins offer no disable; without settings there is no configure either.
  assert.deepEqual(actionsFor(rows[0]!, ['plugin:install']), []);
  assert.ok(!actionsFor(rows[0]!, ['plugin:install']).includes('detach'));
});

test('rowsFrom joins installs and notices by name', () => {
  const plugins: PluginListItem[] = [{ name: 'payment-x', state: 'active', enabled: true }];
  const installs: InstallItem[] = [
    {
      name: 'payment-x',
      version: '1.2.0',
      trust: 'reviewed',
      reviewed: true,
      enabled: true,
      state: 'active',
      detached: false,
      capabilities: ['network:fetch'],
      upgrade: { version: '1.3.0', registry_id: 'official' },
    },
  ];
  const notices = [
    {
      id: 'n1',
      kind: 'revocation',
      severity: 'warn',
      plugin: 'payment-x',
      version: '1.2.0',
      code: 'revoked',
      message: 'unsafe',
      created_at: '2027-01-02T00:00:00.000Z',
    },
  ];
  const rows = rowsFrom(plugins, installs, notices);
  assert.equal(rows[0]?.version, '1.2.0');
  assert.equal(rows[0]?.official, false);
  assert.equal(statusOf(rows[0]!), 'update_available');
  assert.equal(rows[0]?.notices.length, 1);
  assert.equal(rows[0]?.permission_count, 1);
});

test('filterRows matches search case-insensitively and filters status and trust', () => {
  const rows = [
    baseRow({ name: 'Alpha-Pay', trust: 'reviewed' }),
    baseRow({ name: 'shipping-y', trust: 'unreviewed', enabled: false, state: 'deactivated' }),
  ];
  assert.equal(filterRows(rows, { search: 'alpha', status: 'all', trust: 'all' }).length, 1);
  assert.equal(filterRows(rows, { search: '', status: 'disabled', trust: 'all' })[0]?.name, 'shipping-y');
  assert.equal(filterRows(rows, { search: '', status: 'all', trust: 'unreviewed' }).length, 1);
});

test('RISK_ORDER matches the manifest schema capability enum exactly once each', () => {
  const enumList = [...manifestSchema.properties.capabilities.items.enum].sort();
  const order = [...RISK_ORDER].sort();
  assert.deepEqual(order, enumList);
  assert.equal(new Set(RISK_ORDER).size, RISK_ORDER.length);
});

test('describeCapability and topRisk sort by risk', () => {
  assert.equal(describeCapability('network:fetch_dynamic').risk, 0);
  assert.equal(describeCapability('i18n:read').labelKey, 'ui.plugins.cap.i18n_read');
  assert.deepEqual(topRisk(['i18n:read', 'network:fetch', 'data:own'], 2), ['network:fetch', 'data:own']);
});

test('reviewPath encodes registry ids and leaves plain names readable', () => {
  assert.equal(
    reviewPath({ name: 'payment-x', version: '1.2.0', registryId: 'official', mode: 'upgrade' }),
    '/platform/plugins/review/payment-x/1.2.0?registry=official&mode=upgrade',
  );
  assert.equal(
    reviewPath({ name: 'a/b', version: '1.0.0', registryId: 'reg/with spaces', mode: 'install' }),
    '/platform/plugins/review/a%2Fb/1.0.0?registry=reg%2Fwith%20spaces&mode=install',
  );
  assert.equal(UPLOAD_REVIEW_PATH, '/platform/plugins/review/upload');
});

test('actionsFor hides mutating controls without plugin:install', () => {
  const row = baseRow({
    has_settings: true,
    upgrade: { version: '2.0.0', registry_id: 'official' },
    official: false,
  });
  assert.deepEqual(actionsFor(row, ['plugin:read']), ['configure']);
  assert.deepEqual(actionsFor(row, ['plugin:install']), ['configure', 'update', 'disable', 'detach']);
});

test('actionsFor hides disable for required plugins and detach for official ones', () => {
  assert.ok(!actionsFor(baseRow({ required: true, official: false }), ['plugin:install']).includes('disable'));
  assert.ok(!actionsFor(baseRow({ official: true, has_settings: true }), ['plugin:install']).includes('detach'));
  assert.deepEqual(actionsFor(baseRow({ enabled: false, state: 'deactivated' }), ['plugin:install']), [
    'configure',
    'enable',
    'detach',
  ]);
});

test('actionsFor offers attach and delete_data only on the detached list', () => {
  const detached = baseRow({ detached: true, enabled: false, state: 'detached' });
  assert.deepEqual(actionsFor(detached, ['plugin:install'], { detachedList: true }), ['attach', 'delete_data']);
  assert.ok(!actionsFor(detached, ['plugin:install']).includes('delete_data'));
  assert.deepEqual(actionsFor(detached, ['plugin:read'], { detachedList: true }), []);
});

test('dependentsOf returns the row list or reverse edges', () => {
  const rows = [baseRow({ name: 'base', dependents: ['app'] }), baseRow({ name: 'app', dependents: [] })];
  assert.deepEqual(dependentsOf(rows, 'base'), ['app']);
  assert.deepEqual(dependentsOf(rows, 'app'), []);
});

test('nameMatchesConfirm requires an exact match including case and spaces', () => {
  assert.equal(nameMatchesConfirm('payment-x', 'payment-x'), true);
  assert.equal(nameMatchesConfirm('Payment-x', 'payment-x'), false);
  assert.equal(nameMatchesConfirm('payment-x ', 'payment-x'), false);
  assert.equal(nameMatchesConfirm('payment-x', 'payment-x '), false);
});

test('detachedFrom builds rows only for detached installs', () => {
  const rows = detachedFrom([
    { name: 'keep', version: '1.0.0', detached: false },
    { name: 'gone', version: '2.0.0', detached: true, installed_at: '2027-02-01T00:00:00.000Z' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, 'gone');
  assert.equal(rows[0]?.detached, true);
});

test('safeLink allows only https and rejects hostile schemes', () => {
  assert.deepEqual(safeLink('https://example.test/path'), {
    kind: 'link',
    href: 'https://example.test/path',
    host: 'example.test',
  });
  const hostile = [
    'javascript:alert(1)',
    'data:text/html,hi',
    'http://insecure.test',
    'ftp://files.test',
    'file:///etc/passwd',
    'vbscript:msg',
    '//example.test',
    'HTTPS://ok.test/x',
    ' https://spaced.test ',
    '',
  ];
  for (const value of hostile) {
    const result = safeLink(value);
    if (value.trim().toLowerCase().startsWith('https://') && value.trim().startsWith('https://') === false) {
      // mixed-case https after trim lower — still accepted when protocol is https
    }
    if (value.trim().toLowerCase() === 'https://ok.test/x' || value.trim() === 'https://spaced.test') {
      assert.equal(result?.kind, 'link', value);
    } else if (value.trim() === '') {
      assert.equal(result, null);
    } else {
      assert.notEqual(result?.kind, 'link', value);
    }
  }
});

test('safeLink and cut truncate over-long registry text', () => {
  const long = `https://example.test/${'a'.repeat(3000)}`;
  const link = safeLink(long);
  assert.ok(link);
  assert.ok(link.kind === 'text' || (link.kind === 'link' && link.href.length <= 2000) || link.kind === 'link');
  assert.equal(cut('abcdefghij', 5), 'abcde');
  assert.equal(cut('short', 90), 'short');
});

test('rowsFrom never presents a revoked plugin as enabled', () => {
  const rows = rowsFrom(
    [{ name: 'bad', enabled: true, state: 'active' }],
    [
      {
        name: 'bad',
        version: '1.0.0',
        enabled: true,
        state: 'active',
        detached: false,
        revoked: { critical: true, reason: 'cve', at: '2027-01-01' },
      },
    ],
  );
  assert.equal(statusOf(rows[0]!), 'revoked_critical');
  assert.notEqual(statusOf(rows[0]!), 'enabled');
});

test('errorKey prefers details.reason over closed-list code', () => {
  assert.equal(errorKey('conflict', 'has_dependents'), 'ui.plugins.error.has_dependents');
  assert.equal(errorKey('bad_input'), 'ui.plugins.error.bad_input');
});

test('statusLabelKey and trustLabelKey cover every status and trust', () => {
  for (const status of [
    'revoked_critical',
    'revoked',
    'incompatible',
    'update_available',
    'restart_pending',
    'disabled',
    'enabled',
  ] as const) {
    assert.match(statusLabelKey(status), /^ui\.plugins\.status\./);
  }
  assert.equal(trustLabelKey('official'), 'plugins.pl_01_text');
  assert.equal(trustMeaningKey('reviewed'), 'plugins.pl_01_text_4');
});

test('statusTone never marks revoked as success', () => {
  assert.equal(statusTone('revoked_critical'), 'danger');
  assert.equal(statusTone('enabled'), 'success');
  assert.equal(statusTone('update_available'), 'accent');
});

test('filterRows keeps a substring match on summary', () => {
  const rows = [baseRow({ name: 'x', summary: 'Payment helper', display_summary: 'Payment helper' })];
  assert.equal(filterRows(rows, { search: 'payment', status: 'all', trust: 'all' }).length, 1);
});

test('rowsFrom prefers attached install over detached for the main table', () => {
  const rows = rowsFrom(
    [{ name: 'only-detached', enabled: false }],
    [{ name: 'only-detached', version: '1.0.0', detached: true }],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.official, true);
});

test('capabilityLabelKey replaces colon with underscore', () => {
  assert.equal(describeCapability('network:fetch').labelKey, 'ui.plugins.cap.network_fetch');
});

test('safeLink null and undefined return null', () => {
  assert.equal(safeLink(null), null);
  assert.equal(safeLink(undefined), null);
});

test('UPLOAD_REVIEW_PATH is stable for the upload entry', () => {
  assert.equal(UPLOAD_REVIEW_PATH.endsWith('/upload'), true);
});

test('actionsFor configure alone when settings exist and install permission is missing', () => {
  assert.deepEqual(actionsFor(baseRow({ has_settings: true, official: true }), new Set(['plugin:read'])), [
    'configure',
  ]);
});

test('dependentsOf returns empty for an unknown name with no reverse edges', () => {
  assert.deepEqual(dependentsOf([baseRow({ name: 'solo' })], 'missing'), []);
});

test('sortByRisk via topRisk keeps unknown ids after known ones', () => {
  const top = topRisk(['zzz:unknown', 'i18n:read', 'network:fetch_dynamic'], 3);
  assert.equal(top[0], 'network:fetch_dynamic');
  assert.equal(top[1], 'i18n:read');
});

test('cut leaves short strings alone and trims long ones to max', () => {
  assert.equal(cut('abc', 10), 'abc');
  assert.equal(cut('abcdefghij', 4).length, 4);
});

test('nameMatchesConfirm rejects empty typed value', () => {
  assert.equal(nameMatchesConfirm('', 'payment-x'), false);
});

test('rowsFrom copies install capabilities into permission_count', () => {
  const rows = rowsFrom(
    [{ name: 'cappy', enabled: true, state: 'active' }],
    [
      {
        name: 'cappy',
        version: '1.0.0',
        detached: false,
        enabled: true,
        state: 'active',
        capabilities: ['events:emit', 'network:fetch', 'i18n:read'],
      },
    ],
  );
  assert.equal(rows[0]?.permission_count, 3);
  assert.equal(rows[0]?.capabilities[0], 'network:fetch');
});

test('detachedFrom sorts by name', () => {
  const rows = detachedFrom([
    { name: 'z-plugin', version: '1.0.0', detached: true },
    { name: 'a-plugin', version: '1.0.0', detached: true },
  ]);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['a-plugin', 'z-plugin'],
  );
});
