import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createReferenceStore, DataError, OPERATIONS } from '../src/data-api/reference-store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins/kitchen-sink/plugin.json'), 'utf8'));
const A = { tenant: 't1', store: 's1' };
const B = { tenant: 't1', store: 's2' };

function fresh() {
  const store = createReferenceStore();
  store.declare('shop', manifest.tables);
  return store;
}
const payment = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});
const insert = (store, scope, row) => store.execute(scope, 'shop', 'insert', { table: 'payments', row });
const fails = (fn, code) =>
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DataError, `not a DataError: ${error}`);
    assert.equal(error.code, code, error.message);
    return true;
  });

test('the store offers exactly eight operations and no raw query', () => {
  assert.deepEqual(
    [...OPERATIONS],
    ['get', 'list', 'insert', 'insert_if_absent', 'update', 'delete', 'batch', 'adjust'],
  );
  const store = fresh();
  fails(() => store.execute(A, 'shop', 'query', { sql: 'select 1' }), 'unknown_method');
  fails(() => store.execute(A, 'shop', 'raw', {}), 'unknown_method');
});

test('insert returns the host columns, hides the scope and stores a copy', () => {
  const store = fresh();
  const input = payment(1, { raw: { a: [1] } });
  const row = insert(store, A, input);
  assert.match(row.id, /^[0-9a-f-]{36}$/);
  assert.equal(row.version, 1);
  assert.equal(row.created_at, row.updated_at);
  assert.equal(row.event_id, 'e1');
  assert.equal(row.captured_at, null);
  assert.ok(!('tenant_id' in row) && !('store_id' in row));
  input.raw.a.push(2);
  assert.deepEqual(store.execute(A, 'shop', 'get', { table: 'payments', id: row.id }).raw, { a: [1] });
});

test('insert refuses unknown, reserved and missing columns, a plugin id and every wrong value type', () => {
  const store = fresh();
  for (const row of [
    { ...payment(1), nope: 1 },
    { ...payment(2), id: 'mine' },
    { ...payment(3), tenant_id: 't9' },
    { ...payment(4), store_id: 's9' },
    { ...payment(5), version: 5 },
  ]) {
    fails(() => insert(store, A, row), 'bad_input');
  }
  const { status, ...missing } = payment(6);
  assert.equal(status, 'created');
  fails(() => insert(store, A, missing), 'bad_input');
  for (const row of [
    payment(7, { attempts: 1.5 }),
    payment(8, { attempts: '1' }),
    payment(9, { settled: 'yes' }),
    payment(10, { amount: 1000 }),
    payment(11, { amount: '9223372036854775808' }),
    payment(12, { amount: '01' }),
    payment(13, { external_ref: -1 }),
    payment(14, { captured_at: '2026-13-02T10:00:00Z' }),
    payment(15, { captured_at: '2026-12-02' }),
    payment(16, { raw: () => 1 }),
    payment(17, { status: null }),
    payment(18, { status: 5 }),
  ]) {
    fails(() => insert(store, A, row), 'bad_input');
  }
  assert.equal(store.rowCount(A, 'shop', 'payments'), 0);
});

test('timestamps, big amounts and json values are accepted when valid', () => {
  const store = fresh();
  insert(store, A, payment(1, { captured_at: '2026-12-02T10:00:00Z' }));
  insert(
    store,
    A,
    payment(2, {
      captured_at: '2026-12-02T10:00:00.123Z',
      amount: '9223372036854775807',
      external_ref: '12345678901234567',
      raw: { a: [1, 'b', null] },
    }),
  );
  assert.equal(store.rowCount(A, 'shop', 'payments'), 2);
});

test('a unique key conflicts, a null in a unique key does not', () => {
  const store = fresh();
  insert(store, A, payment(1));
  fails(() => insert(store, A, payment(2, { event_id: 'e1' })), 'conflict');
  insert(store, A, payment(3, { event_id: null }));
  insert(store, A, payment(4, { event_id: null }));
  assert.equal(store.rowCount(A, 'shop', 'payments'), 3);
});

test('get, not found and field selection', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  assert.deepEqual(store.execute(A, 'shop', 'get', { table: 'payments', id: row.id }), row);
  fails(() => store.execute(A, 'shop', 'get', { table: 'payments', id: 'missing' }), 'not_found');
  const part = store.execute(A, 'shop', 'get', { table: 'payments', id: row.id, fields: ['status', 'version'] });
  assert.deepEqual(part, { id: row.id, status: 'created', version: 1 });
  fails(() => store.execute(A, 'shop', 'get', { table: 'payments', id: row.id, fields: ['secret'] }), 'bad_input');
});

test('update needs the stored version, bumps it and keeps keys unique', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  const other = insert(store, A, payment(2));
  const next = store.execute(A, 'shop', 'update', {
    table: 'payments',
    id: row.id,
    patch: { status: 'captured' },
    expected_version: 1,
  });
  assert.equal(next.version, 2);
  assert.equal(next.status, 'captured');
  assert.equal(next.event_id, 'e1');
  assert.equal(next.created_at, row.created_at);
  assert.throws(
    () =>
      store.execute(A, 'shop', 'update', {
        table: 'payments',
        id: row.id,
        patch: { status: 'x' },
        expected_version: 1,
      }),
    (error) => error.code === 'version_conflict' && error.details.expected === 1 && error.details.actual === 2,
  );
  fails(
    () =>
      store.execute(A, 'shop', 'update', {
        table: 'payments',
        id: other.id,
        patch: { event_id: 'e1' },
        expected_version: 1,
      }),
    'conflict',
  );
  fails(
    () =>
      store.execute(A, 'shop', 'update', {
        table: 'payments',
        id: other.id,
        patch: { version: 9 },
        expected_version: 1,
      }),
    'bad_input',
  );
  fails(
    () =>
      store.execute(A, 'shop', 'update', {
        table: 'payments',
        id: 'missing',
        patch: { status: 'x' },
        expected_version: 1,
      }),
    'not_found',
  );
  fails(
    () => store.execute(A, 'shop', 'update', { table: 'payments', id: row.id, patch: { status: 'x' } }),
    'bad_input',
  );
});

test('delete with and without an expected version', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  fails(
    () => store.execute(A, 'shop', 'delete', { table: 'payments', id: row.id, expected_version: 2 }),
    'version_conflict',
  );
  assert.deepEqual(store.execute(A, 'shop', 'delete', { table: 'payments', id: row.id, expected_version: 1 }), {
    deleted: true,
  });
  fails(() => store.execute(A, 'shop', 'delete', { table: 'payments', id: row.id }), 'not_found');
  const second = insert(store, A, payment(2));
  assert.deepEqual(store.execute(A, 'shop', 'delete', { table: 'payments', id: second.id }), { deleted: true });
});

test('list pages through every row once with a cursor, in creation order by default', () => {
  const store = fresh();
  const ids = [1, 2, 3, 4, 5].map((n) => insert(store, A, payment(n)).id);
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = store.execute(A, 'shop', 'list', { table: 'payments', limit: 2, ...(cursor ? { cursor } : {}) });
    seen.push(...page.items.map((row) => row.id));
    cursor = page.next_cursor;
    pages += 1;
  } while (cursor);
  assert.deepEqual(seen, ids);
  assert.equal(pages, 3);
});

test('list sorts on an indexed column in both directions and pages without gaps', () => {
  const store = fresh();
  for (const n of [3, 1, 5, 2, 4]) insert(store, A, payment(n));
  const all = (direction) => {
    const out = [];
    let cursor = null;
    do {
      const page = store.execute(A, 'shop', 'list', {
        table: 'payments',
        order_by: { column: 'order_id', direction },
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      out.push(...page.items.map((row) => row.order_id));
      cursor = page.next_cursor;
    } while (cursor);
    return out;
  };
  assert.deepEqual(all('asc'), ['o1', 'o2', 'o3', 'o4', 'o5']);
  assert.deepEqual(all('desc'), ['o5', 'o4', 'o3', 'o2', 'o1']);
});

test('list filters: equality, in, comparison, null and field selection', () => {
  const store = fresh();
  insert(store, A, payment(1, { status: 'created' }));
  insert(store, A, payment(2, { status: 'captured', captured_at: '2026-12-01T00:00:00Z' }));
  insert(store, A, payment(3, { status: 'captured', captured_at: '2026-12-03T00:00:00.5Z' }));
  const list = (where, extra = {}) => store.execute(A, 'shop', 'list', { table: 'payments', where, ...extra }).items;
  assert.deepEqual(
    list({ status: 'captured' }).map((r) => r.order_id),
    ['o2', 'o3'],
  );
  assert.deepEqual(
    list({ status: { in: ['created', 'declined'] } }).map((r) => r.order_id),
    ['o1'],
  );
  assert.deepEqual(
    list({ status: { ne: 'captured' } }).map((r) => r.order_id),
    ['o1'],
  );
  assert.deepEqual(
    list({ captured_at: { gt: '2026-12-02T00:00:00Z' } }).map((r) => r.order_id),
    ['o3'],
  );
  assert.deepEqual(
    list({ captured_at: null }).map((r) => r.order_id),
    ['o1'],
  );
  assert.deepEqual(
    list({ order_id: 'o2', status: 'captured' }).map((r) => r.order_id),
    ['o2'],
  );
  assert.deepEqual(
    list({ status: 'captured' }, { fields: ['order_id'] }).map((r) => Object.keys(r).sort()),
    [
      ['id', 'order_id'],
      ['id', 'order_id'],
    ],
  );
});

test('filters and sorts are only allowed on columns with a declared index', () => {
  const store = fresh();
  insert(store, A, payment(1));
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', where: { amount: '1000' } }), 'filter_not_allowed');
  fails(
    () => store.execute(A, 'shop', 'list', { table: 'payments', where: { attempts: { gt: 0 } } }),
    'filter_not_allowed',
  );
  fails(
    () => store.execute(A, 'shop', 'list', { table: 'payments', order_by: { column: 'attempts' } }),
    'sort_not_allowed',
  );
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', where: { nope: 1 } }), 'bad_input');
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', order_by: { column: 'nope' } }), 'bad_input');
  assert.equal(store.execute(A, 'shop', 'list', { table: 'payments', where: { event_id: 'e1' } }).items.length, 1);
});

test('limit bounds, odd filter shapes and bad cursors are refused', () => {
  const store = fresh();
  for (let n = 1; n <= 3; n += 1) insert(store, A, payment(n));
  for (const limit of [0, 201, 1.5, '2'])
    fails(() => store.execute(A, 'shop', 'list', { table: 'payments', limit }), 'bad_input');
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', where: { status: { $ne: 'x' } } }), 'bad_input');
  fails(
    () => store.execute(A, 'shop', 'list', { table: 'payments', where: { status: { gt: 'a', extra: 1 } } }),
    'bad_input',
  );
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', cursor: 'garbage' }), 'bad_cursor');
  const page = store.execute(A, 'shop', 'list', { table: 'payments', limit: 1 });
  fails(
    () =>
      store.execute(A, 'shop', 'list', {
        table: 'payments',
        limit: 1,
        where: { status: 'created' },
        cursor: page.next_cursor,
      }),
    'bad_cursor',
  );
  fails(
    () =>
      store.execute(A, 'shop', 'list', {
        table: 'payments',
        limit: 1,
        order_by: { column: 'order_id' },
        cursor: page.next_cursor,
      }),
    'bad_cursor',
  );
});

test('two scopes never see each other and the same unique key can exist in both', () => {
  const store = fresh();
  const mine = insert(store, A, payment(1));
  insert(store, B, payment(1));
  assert.equal(store.rowCount(A, 'shop', 'payments'), 1);
  assert.equal(store.rowCount(B, 'shop', 'payments'), 1);
  assert.equal(store.execute(B, 'shop', 'list', { table: 'payments' }).items.length, 1);
  assert.notEqual(store.execute(B, 'shop', 'list', { table: 'payments' }).items[0].id, mine.id);
  fails(() => store.execute(B, 'shop', 'get', { table: 'payments', id: mine.id }), 'not_found');
  fails(
    () =>
      store.execute(B, 'shop', 'update', {
        table: 'payments',
        id: mine.id,
        patch: { status: 'x' },
        expected_version: 1,
      }),
    'not_found',
  );
  fails(() => store.execute(B, 'shop', 'delete', { table: 'payments', id: mine.id }), 'not_found');
  assert.equal(store.execute(A, 'shop', 'get', { table: 'payments', id: mine.id }).status, 'created');
});

test('a plugin cannot pass a scope and cannot reach another plugin table', () => {
  const store = fresh();
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', tenant_id: 't9' }), 'bad_input');
  fails(() => store.execute(A, 'shop', 'list', { table: 'payments', scope: { tenant: 't9' } }), 'bad_input');
  fails(() => store.execute(A, 'shop', 'insert', { table: 'payments', row: payment(1), store_id: 's9' }), 'bad_input');
  fails(() => store.execute(A, 'intruder', 'list', { table: 'payments' }), 'bad_input');
  fails(() => store.execute(A, 'shop', 'list', { table: 'unknown_table' }), 'bad_input');
  assert.throws(
    () => store.execute({ tenant: '', store: 's1' }, 'shop', 'list', { table: 'payments' }),
    (error) => error.code === 'internal_error',
  );
  assert.throws(
    () => store.execute(undefined, 'shop', 'list', { table: 'payments' }),
    (error) => error.code === 'internal_error',
  );
});

test('adversarial inputs are refused and nothing from another scope leaks', () => {
  const store = fresh();
  insert(store, B, payment(9, { status: 'secret-b' }));
  insert(store, A, payment(1));
  const attacks = [
    { table: 'payments; drop table payments' },
    { table: "payments' or '1'='1" },
    { table: 'payments', where: { "status' or '1'='1": 'x' } },
    { table: 'payments', where: { status: { $gt: '' } } },
    { table: 'payments', where: { status: { in: [] } } },
    { table: 'payments', where: { status: { in: Array.from({ length: 51 }, (_, i) => String(i)) } } },
    { table: 'payments', order_by: { column: 'status; select 1' } },
    { table: 'payments', order_by: { column: 'order_id', direction: 'sideways' } },
    { table: 'payments', fields: ['tenant_id'] },
    { table: 'payments', fields: [] },
    { table: 'payments', cursor: Buffer.from(JSON.stringify({ s: 'x', v: null, i: 'x' })).toString('base64url') },
    { table: 'payments', limit: -1 },
    { table: 'payments', where: { order_id: { gt: { nested: true } } } },
    { table: '__proto__' },
    { table: 'constructor' },
  ];
  for (const attack of attacks) {
    let result;
    try {
      result = store.execute(A, 'shop', 'list', attack);
    } catch (error) {
      assert.ok(error instanceof DataError, `${JSON.stringify(attack)} threw ${error}`);
      continue;
    }
    assert.ok(
      result.items.every((row) => row.status !== 'secret-b'),
      `leak with ${JSON.stringify(attack)}`,
    );
  }
});

test('insert_if_absent returns the existing row the second time and refuses a key that is not unique', () => {
  const store = fresh();
  const first = store.execute(A, 'shop', 'insert_if_absent', { table: 'payments', row: payment(1), key: ['event_id'] });
  assert.equal(first.inserted, true);
  const second = store.execute(A, 'shop', 'insert_if_absent', {
    table: 'payments',
    row: payment(1, { status: 'other' }),
    key: ['event_id'],
  });
  assert.equal(second.inserted, false);
  assert.equal(second.row.id, first.row.id);
  assert.equal(second.row.status, 'created');
  assert.equal(store.rowCount(A, 'shop', 'payments'), 1);
  fails(
    () => store.execute(A, 'shop', 'insert_if_absent', { table: 'payments', row: payment(2), key: ['order_id'] }),
    'bad_input',
  );
  fails(
    () =>
      store.execute(A, 'shop', 'insert_if_absent', {
        table: 'payments',
        row: payment(3, { event_id: null }),
        key: ['event_id'],
      }),
    'bad_input',
  );
});

test('batch applies every operation in order and returns one result each', () => {
  const store = fresh();
  const base = insert(store, A, payment(1));
  const out = store.execute(A, 'shop', 'batch', {
    operations: [
      { op: 'insert', table: 'payments', row: payment(2) },
      { op: 'update', table: 'payments', id: base.id, patch: { status: 'captured' }, expected_version: 1 },
      { op: 'insert_if_absent', table: 'payments', row: payment(3), key: ['event_id'] },
    ],
  });
  assert.equal(out.results.length, 3);
  assert.equal(out.results[0].event_id, 'e2');
  assert.equal(out.results[1].version, 2);
  assert.equal(out.results[2].inserted, true);
  assert.equal(store.rowCount(A, 'shop', 'payments'), 3);
});

test('batch is all or nothing: a failing operation undoes the earlier ones', () => {
  const store = fresh();
  const base = insert(store, A, payment(1));
  assert.throws(
    () =>
      store.execute(A, 'shop', 'batch', {
        operations: [
          { op: 'insert', table: 'payments', row: payment(2) },
          { op: 'update', table: 'payments', id: base.id, patch: { status: 'captured' }, expected_version: 1 },
          { op: 'delete', table: 'payments', id: 'missing' },
        ],
      }),
    (error) => error.code === 'not_found' && error.details.batch_index === 2,
  );
  assert.equal(store.rowCount(A, 'shop', 'payments'), 1);
  const after = store.execute(A, 'shop', 'get', { table: 'payments', id: base.id });
  assert.equal(after.status, 'created');
  assert.equal(after.version, 1);
  insert(store, A, payment(2));
});

test('a failed precondition applies nothing, and the duplicate-event pattern changes state once', () => {
  const store = fresh();
  const base = insert(store, A, payment(1, { event_id: null }));
  const deliver = (eventId) =>
    store.execute(A, 'shop', 'batch', {
      preconditions: [{ kind: 'row_absent', table: 'payments', key: { event_id: eventId } }],
      operations: [
        {
          op: 'insert',
          table: 'payments',
          row: payment(100 + Number(eventId.slice(1)), { event_id: eventId, status: 'event' }),
        },
        {
          op: 'update',
          table: 'payments',
          id: base.id,
          patch: { attempts: 1 },
          expected_version: store.execute(A, 'shop', 'get', { table: 'payments', id: base.id }).version,
        },
      ],
    });
  deliver('e7');
  assert.equal(store.execute(A, 'shop', 'get', { table: 'payments', id: base.id }).version, 2);
  assert.throws(
    () => deliver('e7'),
    (error) => error.code === 'precondition_failed' && error.details.index === 0,
  );
  assert.equal(store.execute(A, 'shop', 'get', { table: 'payments', id: base.id }).version, 2);
  assert.equal(store.rowCount(A, 'shop', 'payments'), 2);
});

test('the other precondition kinds hold and fail as written', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  const run = (preconditions) =>
    store.execute(A, 'shop', 'batch', {
      preconditions,
      operations: [{ op: 'insert', table: 'payments', row: payment(50) }],
    });
  fails(() => run([{ kind: 'row_exists', table: 'payments', id: 'missing' }]), 'precondition_failed');
  fails(() => run([{ kind: 'version_is', table: 'payments', id: row.id, version: 2 }]), 'precondition_failed');
  fails(() => run([{ kind: 'row_absent', table: 'payments', key: { order_id: 'o1' } }]), 'bad_input');
  assert.equal(store.rowCount(A, 'shop', 'payments'), 1);
  run([
    { kind: 'row_exists', table: 'payments', id: row.id },
    { kind: 'version_is', table: 'payments', id: row.id, version: 1 },
  ]);
  assert.equal(store.rowCount(A, 'shop', 'payments'), 2);
});

test('a batch has between 1 and 50 operations', () => {
  const store = fresh();
  fails(() => store.execute(A, 'shop', 'batch', { operations: [] }), 'bad_input');
  const many = Array.from({ length: 51 }, (_, n) => ({ op: 'insert', table: 'payments', row: payment(n + 1) }));
  fails(() => store.execute(A, 'shop', 'batch', { operations: many }), 'bad_input');
  assert.equal(store.rowCount(A, 'shop', 'payments'), 0);
});

test('declaring tables again keeps the data', () => {
  const store = fresh();
  insert(store, A, payment(1));
  store.declare('shop', manifest.tables);
  assert.equal(store.rowCount(A, 'shop', 'payments'), 1);
});
