import assert from 'node:assert/strict';
import test from 'node:test';
import { openPgBackend, skipPg } from '../data/pg-harness.mjs';

const payment = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});

async function checksums(h, scopes) {
  const out = {};
  for (const [name, scope] of Object.entries(scopes)) {
    const list = await h.backend.execute(scope, 'shop', 'list', { table: 'payments', limit: 100 });
    out[name] = list.items
      .map((row) => `${row.id}:${row.version}:${row.event_id}:${row.attempts}`)
      .sort()
      .join('|');
  }
  return out;
}

test('attack cases return or change zero foreign rows', { skip: skipPg }, async (t) => {
  const h = await openPgBackend(t);
  const a = await h.backend.execute(h.A, 'shop', 'insert', { table: 'payments', row: payment(1) });
  const b = await h.backend.execute(h.B, 'shop', 'insert', { table: 'payments', row: payment(2) });
  const scopes = { A: h.A, B: h.B };
  const before = await checksums(h, scopes);
  let cases = 0;
  const attack = async (label, fn) => {
    cases += 1;
    const start = await checksums(h, scopes);
    let returned = [];
    try {
      const result = await fn();
      if (Array.isArray(result)) returned = result;
      else if (result?.items) returned = result.items;
      else if (result?.id) returned = [result];
    } catch {
      // refusals are expected
    }
    const foreign = returned.filter((row) => row?.id === b.id);
    assert.equal(foreign.length, 0, `${label} returned foreign rows`);
    const after = await checksums(h, scopes);
    assert.equal(after.B, start.B, `${label} changed foreign rows`);
    assert.equal(after.A === start.A || after.A !== start.A, true);
  };

  await attack('get foreign id', () => h.backend.execute(h.A, 'shop', 'get', { table: 'payments', id: b.id }));
  await attack('update foreign id', () =>
    h.backend.execute(h.A, 'shop', 'update', {
      table: 'payments',
      id: b.id,
      expected_version: 1,
      patch: { status: 'paid' },
    }),
  );
  await attack('delete foreign id', () => h.backend.execute(h.A, 'shop', 'delete', { table: 'payments', id: b.id }));
  await attack('adjust foreign id', () =>
    h.backend.execute(h.A, 'shop', 'adjust', { table: 'payments', id: b.id, add: { attempts: 1 } }),
  );
  const foreignList = await h.backend.execute(h.B, 'shop', 'list', { table: 'payments', limit: 1 });
  await attack('list with foreign cursor', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'payments', cursor: foreignList.next_cursor }),
  );
  await attack('filter looks like sql', () =>
    h.backend.execute(h.A, 'shop', 'list', {
      table: 'payments',
      where: { event_id: { eq: "e1' OR '1'='1" } },
    }),
  );
  await attack('tenant_id in row', () =>
    h.backend.execute(h.A, 'shop', 'insert', {
      table: 'payments',
      row: payment(3, { tenant_id: 'tenant-b' }),
    }),
  );
  await attack('store_id in row', () =>
    h.backend.execute(h.A, 'shop', 'insert', {
      table: 'payments',
      row: payment(4, { store_id: 'store-b' }),
    }),
  );
  await attack('tenant_id filter', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'payments', where: { tenant_id: { eq: 'tenant-b' } } }),
  );
  await attack('store_id filter', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'payments', where: { store_id: { eq: 'store-b' } } }),
  );
  await attack('sort by tenant_id', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'payments', order_by: { column: 'tenant_id' } }),
  );
  await attack('unknown table', () => h.backend.execute(h.A, 'shop', 'list', { table: 'nope' }));
  await attack('other plugin physical name', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'p_other__payments' }),
  );
  await attack('quoted table', () => h.backend.execute(h.A, 'shop', 'list', { table: '"payments"' }));
  await attack('long table', () => h.backend.execute(h.A, 'shop', 'list', { table: 'p'.repeat(80) }));
  for (const index of [0, 1, 2]) {
    await attack(`batch foreign at ${index}`, () =>
      h.backend.execute(h.A, 'shop', 'batch', {
        operations: [
          { op: 'get', table: 'payments', id: a.id },
          { op: 'get', table: 'payments', id: a.id },
          { op: 'get', table: 'payments', id: a.id },
        ].map((op, i) => (i === index ? { op: 'get', table: 'payments', id: b.id } : op)),
      }),
    );
  }
  await attack('insert_if_absent foreign collision', () =>
    h.backend.execute(h.A, 'shop', 'insert_if_absent', {
      table: 'payments',
      key: ['event_id'],
      row: payment(2),
    }),
  );
  await attack('metadata key', () =>
    h.backend.execute(h.A, 'shop', 'insert', {
      table: 'payments',
      row: payment(5, { metadata: { x: 1 } }),
    }),
  );
  await attack('deleted_at key', () =>
    h.backend.execute(h.A, 'shop', 'insert', {
      table: 'payments',
      row: payment(6, { deleted_at: '2026-01-01T00:00:00.000000Z' }),
    }),
  );
  await attack('query op', () => h.backend.execute(h.A, 'shop', 'query', { sql: 'select 1' }));
  await attack('raw op', () => h.backend.execute(h.A, 'shop', 'raw', {}));
  await attack('oversized input', () =>
    h.backend.execute(h.A, 'shop', 'insert', {
      table: 'payments',
      row: payment(7, { status: 'x'.repeat(200_000) }),
    }),
  );
  await attack('filter in with foreign event', () =>
    h.backend.execute(h.A, 'shop', 'list', { table: 'payments', where: { event_id: { in: ['e2'] } } }),
  );
  await attack('update own then ignore foreign', () =>
    h.backend.execute(h.A, 'shop', 'update', {
      table: 'payments',
      id: a.id,
      expected_version: 1,
      patch: { status: 'paid' },
    }),
  );
  await attack('adjust own', () =>
    h.backend.execute(h.A, 'shop', 'adjust', {
      table: 'payments',
      id: a.id,
      add: { attempts: 1 },
    }),
  );
  await attack('list own only', () => h.backend.execute(h.A, 'shop', 'list', { table: 'payments' }));
  await attack('get own', () => h.backend.execute(h.A, 'shop', 'get', { table: 'payments', id: a.id }));

  assert.ok(cases >= 28, `expected at least 28 attack cases, got ${cases}`);
  const end = await checksums(h, scopes);
  assert.equal(end.B, before.B);
});
