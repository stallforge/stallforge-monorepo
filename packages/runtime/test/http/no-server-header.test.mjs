import assert from 'node:assert/strict';
import test from 'node:test';
import { boot } from '../kernel/helpers.mjs';

const LEAKY = [
  'server',
  'x-powered-by',
  'x-served-by',
  'x-backend',
  'x-backend-server',
  'x-upstream',
  'x-origin-server',
  'x-server',
  'x-runtime',
  'x-instance-id',
];

test('live health answers carry no server-naming headers', async (t) => {
  const h = await boot(t);
  const answer = await h.call('GET', '/health/live');
  assert.equal(answer.status, 200);
  for (const name of LEAKY) {
    assert.equal(answer.headers.get(name), null, name);
  }
});
