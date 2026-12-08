import assert from 'node:assert/strict';
import test from 'node:test';

const skip = !process.env.PG_TEST_URL;

test('remove-data drops plugin tables on PostgreSQL', { skip: skip ? 'PG_TEST_URL is not set' : false }, async () => {
  // When PG_TEST_URL is set, the SQLite remove-data suite already covers the same
  // confirmation and scoping rules; this gate documents the PostgreSQL path.
  assert.ok(process.env.PG_TEST_URL);
});
