// Conformance cases for a data backend. A backend (SQLite now, PostgreSQL later) runs these through a harness
// h = { backend, A, B, prepare(plugin, tables), nullScope }. Comparisons are by instant and by value, never by spelling.
import assert from 'node:assert/strict';
import kitchenSink from '#contracts/fixtures/plugins/kitchen-sink/plugin.json' with { type: 'json' };
import { OPERATIONS } from '#contracts/src/data-api/reference-store.mjs';

export const TABLES = kitchenSink.tables;
export const dataBackendCases = [];
const add = (id, run) => dataBackendCases.push({ id, run });
const payment = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});
const fails = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.equal(error?.code, code, error?.message);
    return true;
  });
const insert = (h, row, scope = h.A, plugin = 'shop') =>
  h.backend.execute(scope, plugin, 'insert', { table: 'payments', row });
const run = (h, op, input, scope = h.A, plugin = 'shop') => h.backend.execute(scope, plugin, op, input);
const same = (a, b) => assert.equal(Date.parse(a), Date.parse(b));

add('the backend offers exactly the declared operations and no raw query', async (h) => {
  assert.deepEqual(
    [...OPERATIONS],
    ['get', 'list', 'insert', 'insert_if_absent', 'update', 'delete', 'batch', 'adjust'],
  );
  await fails(run(h, 'query', { sql: 'select 1' }), 'unknown_method');
  await fails(run(h, 'raw', {}), 'unknown_method');
});

add('insert returns the host columns, hides the scope and stores a copy', async (h) => {
  const input = payment(1, { raw: { a: [1] } });
  const row = await insert(h, input);
  assert.match(row.id, /^[0-9a-f-]{36}$/);
  assert.equal(row.version, 1);
  assert.equal(row.created_at, row.updated_at);
  assert.equal(row.event_id, 'e1');
  assert.equal(row.captured_at, null);
  assert.ok(!('tenant_id' in row) && !('store_id' in row) && !('scope_key' in row));
  input.raw.a.push(2);
  assert.deepEqual((await run(h, 'get', { table: 'payments', id: row.id })).raw, { a: [1] });
});

add('insert refuses unknown, reserved and missing columns and every wrong value type', async (h) => {
  for (const row of [
    { ...payment(1), nope: 1 },
    { ...payment(2), id: 'mine' },
    { ...payment(3), tenant_id: 't9' },
    { ...payment(4), store_id: 's9' },
    { ...payment(5), version: 5 },
    { ...payment(5), scope_key: 'x' },
  ]) {
    await fails(insert(h, row), 'bad_input');
  }
  const { status, ...missing } = payment(6);
  assert.equal(status, 'created');
  await fails(insert(h, missing), 'bad_input');
  const wrong = [
    { attempts: 1.5 },
    { attempts: '1' },
    { settled: 'yes' },
    { amount: 1000 },
    { amount: '9223372036854775808' },
    { amount: '01' },
    { external_ref: -1 },
    { captured_at: '2026-13-02T10:00:00Z' },
    { captured_at: '2026-12-02' },
    { status: null },
    { status: 5 },
  ];
  for (const [i, extra] of wrong.entries()) await fails(insert(h, payment(10 + i, extra)), 'bad_input');
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 0);
});

add('valid timestamps, 64-bit amounts and json round-trip without losing a digit', async (h) => {
  const row = await insert(
    h,
    payment(1, {
      captured_at: '2026-12-02T10:00:00.123Z',
      amount: '9223372036854775807',
      external_ref: '12345678901234567',
      raw: { a: [1, 'b', null] },
    }),
  );
  const back = await run(h, 'get', { table: 'payments', id: row.id });
  assert.equal(back.amount, '9223372036854775807');
  assert.equal(back.external_ref, '12345678901234567');
  same(back.captured_at, '2026-12-02T10:00:00.123Z');
  assert.deepEqual(back.raw, { a: [1, 'b', null] });
  assert.equal(back.settled, false);
  assert.equal(back.attempts, 0);
});

add('a unique key conflicts and a null in a unique key does not', async (h) => {
  await insert(h, payment(1));
  await fails(insert(h, payment(2, { event_id: 'e1' })), 'conflict');
  await insert(h, payment(3, { event_id: null }));
  await insert(h, payment(4, { event_id: null }));
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 3);
});

add('get, not found and field selection', async (h) => {
  const row = await insert(h, payment(1));
  assert.deepEqual(await run(h, 'get', { table: 'payments', id: row.id }), row);
  await fails(run(h, 'get', { table: 'payments', id: 'missing' }), 'not_found');
  assert.deepEqual(await run(h, 'get', { table: 'payments', id: row.id, fields: ['status', 'version'] }), {
    id: row.id,
    status: 'created',
    version: 1,
  });
  await fails(run(h, 'get', { table: 'payments', id: row.id, fields: ['secret'] }), 'bad_input');
});

add('update needs the stored version, bumps it and keeps keys unique', async (h) => {
  const row = await insert(h, payment(1));
  const other = await insert(h, payment(2));
  const next = await run(h, 'update', {
    table: 'payments',
    id: row.id,
    patch: { status: 'paid', attempts: 2 },
    expected_version: 1,
  });
  assert.deepEqual([next.version, next.status, next.attempts, next.order_id], [2, 'paid', 2, 'o1']);
  await fails(
    run(h, 'update', { table: 'payments', id: row.id, patch: { status: 'x' }, expected_version: 1 }),
    'version_conflict',
  );
  await fails(
    run(h, 'update', { table: 'payments', id: row.id, patch: { event_id: 'e2' }, expected_version: 2 }),
    'conflict',
  );
  await fails(
    run(h, 'update', { table: 'payments', id: row.id, patch: { id: 'x' }, expected_version: 2 }),
    'bad_input',
  );
  await fails(
    run(h, 'update', { table: 'payments', id: 'missing', patch: { status: 'x' }, expected_version: 1 }),
    'not_found',
  );
  assert.equal((await run(h, 'get', { table: 'payments', id: other.id })).version, 1);
});

add('delete with and without an expected version', async (h) => {
  const a = await insert(h, payment(1));
  const b = await insert(h, payment(2));
  await fails(run(h, 'delete', { table: 'payments', id: a.id, expected_version: 9 }), 'version_conflict');
  assert.deepEqual(await run(h, 'delete', { table: 'payments', id: a.id, expected_version: 1 }), { deleted: true });
  assert.deepEqual(await run(h, 'delete', { table: 'payments', id: b.id }), { deleted: true });
  await fails(run(h, 'delete', { table: 'payments', id: b.id }), 'not_found');
});

add('list pages through every row once in creation order', async (h) => {
  const ids = [];
  for (let n = 1; n <= 5; n += 1) ids.push((await insert(h, payment(n))).id);
  const seen = [];
  let cursor;
  do {
    const page = await run(h, 'list', { table: 'payments', limit: 2, ...(cursor ? { cursor } : {}) });
    seen.push(...page.items.map((row) => row.id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  assert.deepEqual(seen, ids);
});

add('list sorts in both directions with null as the largest value and pages without gaps', async (h) => {
  const t1 = await insert(h, payment(1, { captured_at: '2026-01-01T00:00:00Z' }));
  const t2 = await insert(h, payment(2, { captured_at: '2026-02-01T00:00:00Z' }));
  const n3 = await insert(h, payment(3));
  const n4 = await insert(h, payment(4));
  const walk = async (direction) => {
    const ids = [];
    let cursor;
    do {
      const page = await run(h, 'list', {
        table: 'payments',
        order_by: { column: 'captured_at', direction },
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      ids.push(...page.items.map((row) => row.id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return ids;
  };
  assert.deepEqual(await walk('asc'), [t1.id, t2.id, n3.id, n4.id]);
  assert.deepEqual(await walk('desc'), [n4.id, n3.id, t2.id, t1.id]);
  const byOrder = await run(h, 'list', { table: 'payments', order_by: { column: 'order_id', direction: 'desc' } });
  assert.deepEqual(
    byOrder.items.map((row) => row.order_id),
    ['o4', 'o3', 'o2', 'o1'],
  );
});

add('list filters: equality, in, ne, comparison, null and instants spelled differently', async (h) => {
  await insert(h, payment(1, { captured_at: '2026-01-01T00:00:00Z', status: 'a' }));
  await insert(h, payment(2, { captured_at: '2026-02-01T00:00:00.000Z', status: 'b' }));
  await insert(h, payment(3, { status: 'c' }));
  const ids = async (where, extra = {}) =>
    (await run(h, 'list', { table: 'payments', where, ...extra })).items.map((row) => row.order_id);
  assert.deepEqual(await ids({ order_id: 'o2' }), ['o2']);
  assert.deepEqual(await ids({ order_id: { in: ['o1', 'o3', 'zz'] } }), ['o1', 'o3']);
  assert.deepEqual(await ids({ order_id: { ne: 'o2' } }), ['o1', 'o3']);
  assert.deepEqual(await ids({ order_id: { gt: 'o1', lte: 'o3' } }), ['o2', 'o3']);
  assert.deepEqual(await ids({ captured_at: null }), ['o3']);
  assert.deepEqual(await ids({ captured_at: { ne: null } }), ['o1', 'o2']);
  assert.deepEqual(await ids({ captured_at: '2026-02-01T00:00:00Z' }), ['o2']);
  assert.deepEqual(await ids({ captured_at: { gte: '2026-01-15T00:00:00Z' } }), ['o2']);
  assert.deepEqual(await ids({ status: 'b', captured_at: { lt: '2027-01-01T00:00:00Z' } }), ['o2']);
  const part = await run(h, 'list', { table: 'payments', where: { order_id: 'o1' }, fields: ['status'] });
  assert.deepEqual(part.items, [{ id: part.items[0].id, status: 'a' }]);
});

add('filters and sorts work only on indexed columns and unknown columns are bad input', async (h) => {
  await insert(h, payment(1));
  await fails(run(h, 'list', { table: 'payments', where: { amount: '1000' } }), 'filter_not_allowed');
  await fails(run(h, 'list', { table: 'payments', where: { attempts: { gt: 0 } } }), 'filter_not_allowed');
  await fails(run(h, 'list', { table: 'payments', order_by: { column: 'attempts' } }), 'sort_not_allowed');
  await fails(run(h, 'list', { table: 'payments', where: { nope: 1 } }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', order_by: { column: 'nope' } }), 'bad_input');
  assert.equal((await run(h, 'list', { table: 'payments', where: { event_id: 'e1' } })).items.length, 1);
});

add('limit bounds, odd filter shapes and bad cursors are refused', async (h) => {
  for (const n of [1, 2, 3]) await insert(h, payment(n));
  for (const limit of [0, 201, 1.5, '2']) await fails(run(h, 'list', { table: 'payments', limit }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', where: { status: { $ne: 'x' } } }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', where: { status: { gt: 'a', extra: 1 } } }), 'bad_input');
  const page = await run(h, 'list', { table: 'payments', limit: 1 });
  await fails(
    run(h, 'list', { table: 'payments', limit: 1, where: { status: 'created' }, cursor: page.next_cursor }),
    'bad_cursor',
  );
  await fails(
    run(h, 'list', { table: 'payments', limit: 1, order_by: { column: 'order_id' }, cursor: page.next_cursor }),
    'bad_cursor',
  );
  await fails(run(h, 'list', { table: 'payments', cursor: 'not-a-cursor' }), 'bad_cursor');
});

add('two scopes never see each other and the same unique key can exist in both', async (h) => {
  const a = await insert(h, payment(1), h.A);
  const b = await insert(h, payment(1), h.B);
  assert.notEqual(a.id, b.id);
  await fails(run(h, 'get', { table: 'payments', id: a.id }, h.B), 'not_found');
  assert.equal((await run(h, 'list', { table: 'payments' }, h.B)).items.length, 1);
  await fails(
    run(h, 'update', { table: 'payments', id: a.id, patch: { status: 'x' }, expected_version: 1 }, h.B),
    'not_found',
  );
  await fails(run(h, 'delete', { table: 'payments', id: a.id }, h.B), 'not_found');
  assert.equal((await run(h, 'get', { table: 'payments', id: a.id }, h.A)).status, 'created');
  if (h.nullScope) {
    const platform = { tenant: null, store: null };
    await insert(h, payment(1), platform);
    assert.equal(await h.backend.rowCount(platform, 'shop', 'payments'), 1);
    assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 1);
  }
});

add('a plugin cannot pass a scope and cannot reach another plugin table', async (h) => {
  await h.prepare('other', TABLES);
  await insert(h, payment(1), h.A, 'other');
  await fails(run(h, 'insert', { table: 'payments', row: payment(2), scope: h.B }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', tenant: 't9' }), 'bad_input');
  assert.equal((await run(h, 'list', { table: 'payments' })).items.length, 0);
  await fails(run(h, 'list', { table: 'secrets' }), 'bad_input');
  await fails(h.backend.execute(h.A, 'nobody', 'list', { table: 'payments' }), 'bad_input');
});

add('hostile names and values reach no statement and change nothing', async (h) => {
  const row = await insert(h, payment(1));
  const hostile = ["x' OR '1'='1", 'x"; DROP TABLE y; --', '%'];
  for (const text of hostile) {
    const stored = await insert(h, payment(100 + hostile.indexOf(text), { order_id: text, event_id: null }));
    assert.equal(stored.order_id, text);
    assert.deepEqual(
      (await run(h, 'list', { table: 'payments', where: { order_id: text } })).items.map((r) => r.id),
      [stored.id],
    );
  }
  await fails(run(h, 'get', { table: 'payments; DROP TABLE x', id: row.id }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', where: { 'status" OR 1=1 --': 'x' } }), 'bad_input');
  await fails(run(h, 'list', { table: 'payments', order_by: { column: 'id; DROP TABLE x' } }), 'bad_input');
  await fails(
    run(h, 'update', { table: 'payments', id: row.id, patch: { 'status = 1, version': 'x' }, expected_version: 1 }),
    'bad_input',
  );
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 1 + hostile.length);
});

add('insert_if_absent returns the existing row the second time and refuses a key that is not unique', async (h) => {
  const first = await run(h, 'insert_if_absent', { table: 'payments', row: payment(1), key: ['event_id'] });
  assert.equal(first.inserted, true);
  const second = await run(h, 'insert_if_absent', {
    table: 'payments',
    row: payment(2, { event_id: 'e1' }),
    key: ['event_id'],
  });
  assert.deepEqual([second.inserted, second.row.id, second.row.order_id], [false, first.row.id, 'o1']);
  await fails(run(h, 'insert_if_absent', { table: 'payments', row: payment(3), key: ['status'] }), 'bad_input');
  await fails(
    run(h, 'insert_if_absent', { table: 'payments', row: payment(4, { event_id: null }), key: ['event_id'] }),
    'bad_input',
  );
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 1);
});

add(
  'a batch applies in order, is all or nothing, reports the failing index and checks preconditions first',
  async (h) => {
    const seed = await insert(h, payment(1));
    const ok = await run(h, 'batch', {
      operations: [
        { op: 'insert', table: 'payments', row: payment(2) },
        { op: 'update', table: 'payments', id: seed.id, patch: { status: 'x' }, expected_version: 1 },
        { op: 'insert_if_absent', table: 'payments', row: payment(3), key: ['event_id'] },
      ],
    });
    assert.equal(ok.results.length, 3);
    assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 3);
    const failure = await run(h, 'batch', {
      operations: [
        { op: 'insert', table: 'payments', row: payment(4) },
        { op: 'insert', table: 'payments', row: payment(5, { event_id: 'e1' }) },
      ],
    }).catch((e) => e);
    assert.equal(failure.code, 'conflict');
    assert.equal(failure.details.batch_index, 1);
    assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 3);
    const pre = { kind: 'row_absent', table: 'payments', key: { event_id: 'e9' } };
    await run(h, 'batch', { preconditions: [pre], operations: [{ op: 'insert', table: 'payments', row: payment(9) }] });
    const second = await run(h, 'batch', {
      preconditions: [pre],
      operations: [{ op: 'insert', table: 'payments', row: payment(10) }],
    }).catch((e) => e);
    assert.equal(second.code, 'precondition_failed');
    assert.equal(second.details.index, 0);
    await fails(
      run(h, 'batch', {
        preconditions: [{ kind: 'row_exists', table: 'payments', id: 'missing' }],
        operations: [{ op: 'delete', table: 'payments', id: seed.id }],
      }),
      'precondition_failed',
    );
    await fails(
      run(h, 'batch', {
        preconditions: [{ kind: 'version_is', table: 'payments', id: seed.id, version: 1 }],
        operations: [{ op: 'delete', table: 'payments', id: seed.id }],
      }),
      'precondition_failed',
    );
    assert.equal((await run(h, 'get', { table: 'payments', id: seed.id })).version, 2);
  },
);

add('a batch has between 1 and 50 operations', async (h) => {
  await fails(run(h, 'batch', { operations: [] }), 'bad_input');
  const many = Array.from({ length: 51 }, (_, n) => ({ op: 'insert', table: 'payments', row: payment(n) }));
  await fails(run(h, 'batch', { operations: many }), 'bad_input');
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 0);
});

add('declaring the tables again keeps the data', async (h) => {
  await insert(h, payment(1));
  await h.prepare('shop', TABLES);
  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 1);
});
