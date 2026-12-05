import assert from 'node:assert/strict';
import test from 'node:test';
import { dataBackendCases, TABLES } from '../src/data-api/conformance-cases.mjs';
import { createReferenceStore } from '../src/data-api/reference-store.mjs';

const A = { tenant: 't1', store: 's1' };
const B = { tenant: 't1', store: 's2' };

// The in-memory reference runs the shared cases through the same harness shape a real backend uses.
function referenceHarness() {
  const store = createReferenceStore();
  const backend = {
    name: 'reference',
    declare: async (plugin, tables) => store.declare(plugin, tables),
    execute: async (scope, plugin, op, input) => store.execute(scope, plugin, op, input),
    rowCount: async (scope, plugin, table) => store.rowCount(scope, plugin, table),
  };
  store.declare('shop', TABLES);
  return { backend, A, B, prepare: async (plugin, tables) => store.declare(plugin, tables), nullScope: false };
}

test('the shared case list is not empty and every id is unique', () => {
  assert.ok(dataBackendCases.length >= 25);
  const ids = dataBackendCases.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of dataBackendCases) assert.equal(typeof item.run, 'function');
});

test('the shared cases name the adjust behaviors', () => {
  const ids = dataBackendCases.map((item) => item.id);
  for (const needle of [
    'adjust changes the row',
    'failed guard',
    'two scopes',
    'batch of adjusts',
    'parallel guarded adjusts',
  ])
    assert.ok(
      ids.some((id) => id.includes(needle)),
      needle,
    );
});

for (const { id, run } of dataBackendCases) {
  test(`reference store: ${id}`, async () => {
    await run(referenceHarness());
  });
}
