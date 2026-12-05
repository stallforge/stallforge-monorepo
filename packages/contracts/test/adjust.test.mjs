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
const adjust = (store, scope, input) => store.execute(scope, 'shop', 'adjust', { table: 'payments', ...input });
const get = (store, scope, id) => store.execute(scope, 'shop', 'get', { table: 'payments', id });
const fails = (fn, code, check) =>
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DataError, `not a DataError: ${error}`);
    assert.equal(error.code, code, error.message);
    if (check) check(error);
    return true;
  });
const reason = (expected) => (error) => assert.equal(error.details.reason, expected);

test('the operation list has eight members and ends with adjust', () => {
  assert.equal(OPERATIONS.length, 8);
  assert.equal(OPERATIONS[7], 'adjust');
});

test('a guarded adjust changes the row and returns it; a failed guard leaves it untouched', () => {
  const store = fresh();
  const row = insert(store, A, payment(1, { attempts: 2 }));
  const next = adjust(store, A, {
    id: row.id,
    require: [{ field: 'attempts', op: 'gte', value: 1 }],
    add: { attempts: -1 },
  });
  assert.equal(next.attempts, 1);
  assert.equal(next.version, 2);
  fails(
    () =>
      adjust(store, A, { id: row.id, require: [{ field: 'attempts', op: 'gte', value: 2 }], add: { attempts: -1 } }),
    'precondition_failed',
    (error) => {
      assert.equal(error.details.index, 0);
      assert.equal(error.details.field, 'attempts');
    },
  );
  const after = get(store, A, row.id);
  assert.equal(after.attempts, 1);
  assert.equal(after.version, 2);
});

test('adjust can set columns together with an add, and with set alone', () => {
  const store = fresh();
  const row = insert(store, A, payment(1, { attempts: 1 }));
  const both = adjust(store, A, { id: row.id, add: { attempts: 4 }, set: { status: 'retrying' } });
  assert.equal(both.attempts, 5);
  assert.equal(both.status, 'retrying');
  const only = adjust(store, A, { id: row.id, set: { status: 'done' } });
  assert.equal(only.status, 'done');
  assert.equal(only.version, 3);
});

test('an unknown id is not found; wrong columns and deltas are bad_input with a reason', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  fails(() => adjust(store, A, { id: 'missing', add: { attempts: 1 } }), 'not_found');
  fails(() => adjust(store, A, { id: row.id, add: { nope: 1 } }), 'bad_input', reason('unknown_column'));
  fails(() => adjust(store, A, { id: row.id, add: { status: 1 } }), 'bad_input', reason('not_numeric'));
  fails(
    () => adjust(store, A, { id: row.id, add: { attempts: 1 }, set: { attempts: 5 } }),
    'bad_input',
    reason('add_and_set'),
  );
  fails(() => adjust(store, A, { id: row.id, add: { attempts: '1' } }), 'bad_input', reason('bad_delta'));
  fails(() => adjust(store, A, { id: row.id, add: { attempts: 1.5 } }), 'bad_input');
  fails(
    () => adjust(store, A, { id: row.id, require: [{ field: 'nope', op: 'eq', value: 1 }], add: { attempts: 1 } }),
    'bad_input',
    reason('unknown_column'),
  );
  fails(
    () => adjust(store, A, { id: row.id, require: [{ field: 'raw', op: 'eq', value: 1 }], add: { attempts: 1 } }),
    'bad_input',
    reason('unknown_column'),
  );
  assert.equal(get(store, A, row.id).version, 1);
});

test('adjusting a null column is bad_input', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  assert.equal(row.external_ref, null);
  fails(() => adjust(store, A, { id: row.id, add: { external_ref: '1' } }), 'bad_input', reason('null_column'));
  const set = adjust(store, A, { id: row.id, set: { external_ref: '5' } });
  assert.equal(adjust(store, A, { id: row.id, add: { external_ref: '-2' } }).external_ref, '3');
  assert.equal(set.version, 2);
});

test('money adds stay between zero and the largest minor-unit value', () => {
  const store = fresh();
  const row = insert(store, A, payment(1, { amount: '10' }));
  assert.equal(adjust(store, A, { id: row.id, add: { amount: '-5' } }).amount, '5');
  assert.equal(adjust(store, A, { id: row.id, add: { amount: 7 } }).amount, '12');
  const before = get(store, A, row.id);
  fails(() => adjust(store, A, { id: row.id, add: { amount: '-13' } }), 'bad_input', reason('out_of_range'));
  fails(
    () => adjust(store, A, { id: row.id, add: { amount: '9223372036854775807' } }),
    'bad_input',
    reason('out_of_range'),
  );
  assert.deepEqual(get(store, A, row.id), before);
});

test('an integer add that leaves the safe range is out_of_range', () => {
  const store = fresh();
  const row = insert(store, A, payment(1, { attempts: Number.MAX_SAFE_INTEGER }));
  fails(() => adjust(store, A, { id: row.id, add: { attempts: 1 } }), 'bad_input', reason('out_of_range'));
});

test('a unique key clash through set is a conflict and changes nothing', () => {
  const store = fresh();
  insert(store, A, payment(1));
  const second = insert(store, A, payment(2));
  fails(() => adjust(store, A, { id: second.id, set: { event_id: 'e1' } }), 'conflict');
  assert.equal(get(store, A, second.id).event_id, 'e2');
});

test('adjust keeps scopes apart', () => {
  const store = fresh();
  const a = insert(store, A, payment(1, { attempts: 3 }));
  const b = insert(store, B, payment(1, { attempts: 3 }));
  adjust(store, A, { id: a.id, require: [{ field: 'attempts', op: 'gt', value: 0 }], add: { attempts: -1 } });
  assert.equal(get(store, A, a.id).attempts, 2);
  assert.equal(get(store, B, b.id).attempts, 3);
  fails(() => adjust(store, B, { id: a.id, add: { attempts: -1 } }), 'not_found');
});

test('inside a batch, a failing third adjust undoes the first two and reports its index', () => {
  const store = fresh();
  const rows = [1, 2, 3].map((n) => insert(store, A, payment(n, { attempts: n === 3 ? 0 : 5 })));
  const op = (row, extra) => ({ op: 'adjust', table: 'payments', id: row.id, ...extra });
  fails(
    () =>
      store.execute(A, 'shop', 'batch', {
        operations: [
          op(rows[0], { add: { attempts: -1 } }),
          op(rows[1], { add: { attempts: -2 } }),
          op(rows[2], { require: [{ field: 'attempts', op: 'gte', value: 1 }], add: { attempts: -1 } }),
        ],
      }),
    'precondition_failed',
    (error) => assert.equal(error.details.batch_index, 2),
  );
  assert.equal(get(store, A, rows[0].id).attempts, 5);
  assert.equal(get(store, A, rows[1].id).attempts, 5);
  assert.equal(get(store, A, rows[0].id).version, 1);

  const done = store.execute(A, 'shop', 'batch', {
    operations: [
      op(rows[0], { require: [{ field: 'attempts', op: 'gte', value: 1 }], add: { attempts: -1 } }),
      op(rows[1], { require: [{ field: 'attempts', op: 'gte', value: 1 }], add: { attempts: -2 } }),
    ],
  });
  assert.equal(done.results[0].attempts, 4);
  assert.equal(done.results[1].attempts, 3);
});

test('the schema refuses an adjust without add or set, too many guards, too many add keys and unknown keys', () => {
  const store = fresh();
  const row = insert(store, A, payment(1));
  const guard = { field: 'attempts', op: 'gte', value: 0 };
  const input = (extra) => ({ table: 'payments', id: row.id, ...extra });
  const refused = (extra) =>
    fails(
      () => store.execute(A, 'shop', 'adjust', input(extra)),
      'bad_input',
      (error) => assert.equal(error.details.reason, 'schema'),
    );
  refused({});
  refused({ require: [guard] });
  refused({ add: { attempts: 1 }, require: Array.from({ length: 6 }, () => guard) });
  refused({ add: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`c${i}`, 1])) });
  refused({ add: {} });
  refused({ add: { attempts: 1 }, extra: true });
  refused({ add: { attempts: 1 }, require: [{ field: 'attempts', op: 'like', value: 1 }] });
  refused({ add: { attempts: 1 }, tenant_id: 'x' });
  fails(
    () => store.execute(A, 'shop', 'batch', { operations: [{ op: 'adjust', table: 'payments', id: row.id }] }),
    'bad_input',
  );
});
