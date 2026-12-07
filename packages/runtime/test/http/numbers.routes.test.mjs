import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createNumbersRoutes } from '../../src/http/numbers.routes.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { createNumbers } from '../../src/numbers/series.mjs';
import { addSuperuser, makeRbac, seedRows } from '../rbac/helpers.mjs';
import { call, makeLayer } from './helpers.mjs';

async function seedDefault(store) {
  await store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES ('t1', 'Default', 'active', 'default', ?)`,
    ['2030-01-01T00:00:00.000Z'],
  );
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES ('s1', 't1', 'Default store', 'active', 'default', ?)`,
    ['2030-01-01T00:00:00.000Z'],
  );
}

async function openNumbers(t) {
  const harness = await makeRbac();
  t.after(() => harness.close());
  await seedDefault(harness.store);
  const audit = createAudit({ store: harness.store });
  const numbers = createNumbers({ store: harness.store });
  const root = await addSuperuser(harness, 'Owner');
  const staff = new Map([['root', { id: root.id, type: 'staff', superuser: true }]]);
  const seeded = { ...harness, resolver: harness.rbac.resolver };
  const reader = await seedRows(seeded, { policies: ['series:read'] });
  staff.set('reader', { id: reader.actorId, type: 'staff' });

  const authenticate = harness.rbac.withPermissions(async (input) => staff.get(input.headers['x-actor']) ?? null);
  const routes = createNumbersRoutes(() => ({ store: harness.store, numbers, audit }));
  const idempotency = createIdempotency({
    store: harness.store,
    scope: () => ({ tenant: 't1', store: 's1' }),
  });
  const { layer } = makeLayer(routes, { authorize: harness.rbac.authorize, authenticate, idempotency });
  const asRoot = (suffix = '') => ({
    'x-actor': 'root',
    'idempotency-key': `ik-series-${suffix || Math.random().toString(36).slice(2)}`,
  });
  return { harness, layer, asRoot, numbers, store: harness.store };
}

test('define and list a series, then allocate the first number', async (t) => {
  const { layer, asRoot, numbers, store } = await openNumbers(t);
  const created = await call(layer, 'POST', '/api/numbers/series', {
    headers: asRoot('define'),
    body: { name: 'invoice', prefix: 'INV-', pad_width: 6, start: 1 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.name, 'invoice');

  const listed = await call(layer, 'GET', '/api/numbers/series', { headers: { 'x-actor': 'root' } });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.series.length, 1);
  assert.equal(listed.json.series[0].name, 'invoice');
  assert.equal(listed.json.series[0].next_value, 1);
  assert.equal(listed.json.series[0].include_year, false);

  const first = await numbers.allocateStandalone(
    { tenant: 't1', store: 's1' },
    { series: 'invoice', document_type: 'invoice', document_id: 'doc-1' },
  );
  assert.equal(first.number, 'INV-000001');
  assert.equal(first.created, true);
  const again = await numbers.allocateStandalone(
    { tenant: 't1', store: 's1' },
    { series: 'invoice', document_type: 'invoice', document_id: 'doc-1' },
  );
  assert.equal(again.number, 'INV-000001');
  assert.equal(again.created, false);

  const audit = await store.get(`SELECT action, target FROM audit_log WHERE action = ?`, ['numbers.series.define']);
  assert.equal(audit.target, 'invoice');
});

test('repeat define conflicts, bad pad width and missing write are refused', async (t) => {
  const { layer, asRoot } = await openNumbers(t);
  assert.equal(
    (
      await call(layer, 'POST', '/api/numbers/series', {
        headers: asRoot('one'),
        body: { name: 'invoice', prefix: 'INV-', pad_width: 6, start: 1 },
      })
    ).status,
    201,
  );
  const conflict = await call(layer, 'POST', '/api/numbers/series', {
    headers: asRoot('two'),
    body: { name: 'invoice', prefix: 'INV-', pad_width: 6, start: 1 },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error.code, 'conflict');

  const badPad = await call(layer, 'POST', '/api/numbers/series', {
    headers: asRoot('pad'),
    body: { name: 'order', prefix: 'O-', pad_width: 13, start: 1 },
  });
  assert.equal(badPad.status, 400);

  assert.equal(
    (
      await call(layer, 'POST', '/api/numbers/series', {
        headers: { 'x-actor': 'reader', 'idempotency-key': 'ik-reader' },
        body: { name: 'order', prefix: 'O-', pad_width: 6, start: 1 },
      })
    ).status,
    403,
  );
});
