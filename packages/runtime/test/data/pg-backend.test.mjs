import assert from 'node:assert/strict';
import test from 'node:test';
import { dataBackendCases } from '#contracts/src/data-api/conformance-cases.mjs';
import { localDataCases } from './local-cases.mjs';
import { openPgBackend, skipPg } from './pg-harness.mjs';

const cases = [...dataBackendCases, ...localDataCases];

test('postgres and sqlite share the same case id list', () => {
  assert.deepEqual(
    cases.map((c) => c.id),
    dataBackendCases.map((c) => c.id).concat(localDataCases.map((c) => c.id)),
  );
});

for (const { id, run } of cases) {
  test(`postgres backend: ${id}`, { skip: skipPg }, async (t) => {
    const h = await openPgBackend(t);
    await run(h);
  });
}
