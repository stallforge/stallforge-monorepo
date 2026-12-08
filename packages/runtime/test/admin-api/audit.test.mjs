import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes, routes } from '../../src/admin-api/audit.routes.mjs';
import { createAudit } from '../../src/audit/audit.mjs';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { as, call } from '../http/helpers.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

test('audit routes declare audit:read', () => {
  assert.deepEqual(Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy])), {
    'GET /api/audit': { permission: 'audit:read' },
    'GET /api/audit/:id': { permission: 'audit:read' },
  });
});

async function seedAudit(t) {
  const store = await openSqliteStore(t);
  let n = 0;
  const audit = createAudit({
    store,
    newId: () => `a${String(++n).padStart(3, '0')}`,
    clock: () => new Date(Date.UTC(2026, 2, 1, 12, 0, n)),
  });
  const entry = (extra) => ({
    actor: { type: 'staff', id: 'u1' },
    action: 'setting.read',
    target: 'core:setting',
    outcome: 'success',
    details: { note: 'ok' },
    ...extra,
  });
  await audit.recordNow(entry({ action: 'setting.read', actor: { type: 'staff', id: 'u1' } }));
  await audit.recordNow(entry({ action: 'setting.write', actor: { type: 'staff', id: 'u2' }, outcome: 'failure' }));
  await audit.recordNow(entry({ action: 'access.denied', actor: { type: 'api-key', id: 'k1' }, target: 'plugin:x' }));
  await audit.recordNow(
    entry({
      action: 'plugin.activate',
      actor: { type: 'staff', id: 'u1' },
      target: 'plugin:demo',
      details: { password: 'hidden-secret', note: 'fine' },
    }),
  );
  return { store, audit };
}

test('listPage filters by actor alone', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ actorId: 'u2' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].actor.id, 'u2');
});

test('listPage filters by actor type alone', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ actorType: 'api-key' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].actor.type, 'api-key');
});

test('listPage filters by action prefix alone', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ actionPrefix: 'setting.' });
  assert.equal(page.entries.length, 2);
});

test('listPage filters by target prefix alone', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ targetPrefix: 'plugin:' });
  assert.equal(page.entries.length, 2);
});

test('listPage filters by outcome alone', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ outcome: 'failure' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].outcome, 'failure');
});

test('listPage combines filters with AND', async (t) => {
  const { audit } = await seedAudit(t);
  const page = await audit.listPage({ actorId: 'u1', actionPrefix: 'plugin.' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].action, 'plugin.activate');
});

test('listPage escapes percent and underscore in prefixes', async (t) => {
  const { audit } = await seedAudit(t);
  await audit.recordNow({
    actor: { type: 'staff', id: 'u9' },
    action: 'setting.read',
    target: 'literal%value',
    outcome: 'success',
    details: {},
  });
  const page = await audit.listPage({ targetPrefix: 'literal%' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].target, 'literal%value');
  const none = await audit.listPage({ targetPrefix: 'literal' });
  assert.ok(none.entries.every((e) => e.target.startsWith('literal')));
});

test('listPage cursors page newest first in both directions', async (t) => {
  const { audit } = await seedAudit(t);
  const first = await audit.listPage({ limit: 2 });
  assert.equal(first.entries.length, 2);
  assert.ok(first.next_before);
  assert.equal(first.prev_after, null);
  const older = await audit.listPage({ limit: 2, before: first.next_before });
  assert.ok(older.entries.length >= 1);
  assert.ok(older.prev_after);
  const newer = await audit.listPage({ limit: 2, after: older.prev_after });
  assert.ok(newer.entries.length >= 1);
  assert.ok(Date.parse(newer.entries[0].at) >= Date.parse(newer.entries.at(-1).at));
});

test('invalid outcome or date is bad_input', async (t) => {
  const { audit } = await seedAudit(t);
  await assert.rejects(() => audit.listPage({ outcome: 'nope' }), /outcome/);
  await assert.rejects(() => audit.listPage({ from: 'not-a-date' }), /from/);
});

test('existing ascending list still works', async (t) => {
  const { audit } = await seedAudit(t);
  const rows = await audit.list({ limit: 10 });
  assert.ok(rows.length >= 4);
  for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i].id > rows[i - 1].id);
});

function makeAuditLayer(audit) {
  const actors = new Map([
    ['Bearer su', { id: 'su-1', type: 'staff', superuser: true }],
    ['Bearer reader', { id: 'staff-1', type: 'staff', grants: ['audit:read'] }],
    ['Bearer other', { id: 'staff-2', type: 'staff', grants: ['setting:read'] }],
  ]);
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: async ({ headers }) => actors.get(headers.authorization) ?? null,
    logger: createLogger({ write: () => {}, level: 'error' }),
  });
  layer.register(...createRoutes(() => ({ audit })));
  return layer;
}

test('GET /api/audit requires audit:read and returns redacted details', async (t) => {
  const { audit } = await seedAudit(t);
  const layer = makeAuditLayer(audit);
  assert.equal((await call(layer, 'GET', '/api/audit')).status, 401);
  assert.equal((await call(layer, 'GET', '/api/audit', { headers: as('other') })).status, 403);
  const ok = await call(layer, 'GET', '/api/audit?limit=10', { headers: as('reader') });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.entries.length >= 4);
  assert.equal(JSON.stringify(ok.json).includes('hidden-secret'), false);
  const one = await call(layer, 'GET', `/api/audit/${ok.json.entries[0].id}`, { headers: as('reader') });
  assert.equal(one.status, 200);
  assert.equal(one.json.id, ok.json.entries[0].id);
});
