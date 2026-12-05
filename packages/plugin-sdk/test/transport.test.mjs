import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost } from '../src/host-fake.mjs';
import { baseManifest } from '../src/testkit.mjs';
import { createLoopbackTransport, MAX_MESSAGE_BYTES } from '../src/transport-loopback.mjs';

function attached() {
  const host = createHost();
  const manifest = baseManifest({
    name: 't',
    capabilities: ['data:own', 'audit:write'],
    tables: [
      {
        name: 'notes',
        columns: [
          { name: 'title', type: 'text' },
          { name: 'meta', type: 'json', nullable: true },
        ],
      },
    ],
  });
  host.attachPlugin({ manifest, handlers: {}, ctx: null });
  return host;
}
const isPlainObject = (value) => Object.getPrototypeOf(value) === Object.prototype;

test('a function argument is rejected with a plain not_plain error and counted', async () => {
  const transport = createLoopbackTransport(attached());
  await assert.rejects(
    () => transport.call('t', 'audit.record', [{ action: 'a.b', details: () => 1 }]),
    (error) => error.code === 'not_plain' && isPlainObject(error) && isPlainObject(error.details),
  );
  assert.equal(transport.stats.rejected, 1);
});

test('a host error crosses as code, message and details in a plain object', async () => {
  const transport = createLoopbackTransport(attached());
  await assert.rejects(
    () => transport.call('t', 'data.get', [{ table: 'notes', id: 'missing' }]),
    (error) =>
      isPlainObject(error) &&
      error.code === 'not_found' &&
      typeof error.message === 'string' &&
      'details' in error &&
      !(error instanceof Error),
  );
});

test('a non-plain result from the host is rejected', async () => {
  const transport = createLoopbackTransport({ invoke: async () => new Date() });
  await assert.rejects(
    () => transport.call('t', 'data.get', [{}]),
    (error) => error.code === 'not_plain',
  );
});

test('the host gets a copy of the arguments and the caller gets a copy of the result', async () => {
  const host = attached();
  const transport = createLoopbackTransport(host);
  const row = { title: 'a', meta: { n: 1 } };
  const stored = await transport.call('t', 'data.insert', [{ table: 'notes', row }]);
  row.meta.n = 99;
  const fetched = await transport.call('t', 'data.get', [{ table: 'notes', id: stored.id }]);
  assert.equal(fetched.meta.n, 1);
  fetched.meta.n = 5;
  assert.equal((await transport.call('t', 'data.get', [{ table: 'notes', id: stored.id }])).meta.n, 1);
  const shared = { fixed: { a: 1 } };
  const echo = createLoopbackTransport({ invoke: async () => shared });
  const result = await echo.call('t', 'x.y', []);
  assert.notEqual(result, shared);
  assert.notEqual(result.fixed, shared.fixed);
});

test('a message over the size limit is refused with payload_too_large', async () => {
  const transport = createLoopbackTransport(attached());
  const huge = 'x'.repeat(MAX_MESSAGE_BYTES + 1);
  await assert.rejects(
    () => transport.call('t', 'audit.record', [{ action: 'a.b', details: { huge } }]),
    (error) => error.code === 'payload_too_large',
  );
});

test('an error thrown without a code gets internal_error', async () => {
  const transport = createLoopbackTransport({
    invoke: async () => {
      throw new Error('boom');
    },
  });
  await assert.rejects(
    () => transport.call('t', 'x.y', []),
    (error) => error.code === 'internal_error' && error.message === 'boom',
  );
});
