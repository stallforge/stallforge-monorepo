import assert from 'node:assert/strict';
import test from 'node:test';
import { streamBody } from '../../src/http/body.mjs';

const KIB = 1024;
const sourceOf = (chunks, stats = {}) => {
  let i = 0;
  stats.pulled = 0;
  stats.cancelled = false;
  return new ReadableStream(
    {
      pull(controller) {
        if (i >= chunks.length) return controller.close();
        stats.pulled += 1;
        controller.enqueue(chunks[i++]);
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
};
const requestOf = (stream, headers = {}) =>
  new Request('http://localhost/up', { method: 'POST', body: stream, duplex: 'half', headers });
const drain = async (iterable) => {
  const sizes = [];
  for await (const chunk of iterable) sizes.push(chunk.byteLength);
  return sizes;
};

test('chunks are at most 256 KiB whatever size the source delivers, and add up to the body', async () => {
  const sizes = await drain(streamBody(requestOf(sourceOf([new Uint8Array(1024 * KIB)])), { maxBytes: 4096 * KIB }));
  assert.ok(sizes.every((n) => n <= 256 * KIB));
  assert.equal(
    sizes.reduce((a, b) => a + b, 0),
    1024 * KIB,
  );
  assert.equal(sizes.length, 4);
});

test('an empty body yields nothing', async () => {
  assert.deepEqual(
    await drain(streamBody(new Request('http://localhost/up', { method: 'POST' }), { maxBytes: 10 })),
    [],
  );
});

test('the count stops reading the moment it passes the limit and no byte over the limit is delivered', async () => {
  const stats = {};
  const chunks = Array.from({ length: 50 }, () => new Uint8Array(64 * KIB));
  const seen = [];
  await assert.rejects(
    async () => {
      for await (const chunk of streamBody(requestOf(sourceOf(chunks, stats)), { maxBytes: 200_000 })) {
        seen.push(chunk.byteLength);
      }
    },
    (error) => error.code === 'payload_too_large' && error.status === 413,
  );
  assert.ok(seen.reduce((a, b) => a + b, 0) <= 200_000);
  assert.ok(stats.pulled <= 4, `pulled ${stats.pulled} chunks`);
  assert.equal(stats.cancelled, true);
});

test('a declared length over the limit fails before any read', async () => {
  const stats = {};
  await assert.rejects(
    () =>
      drain(
        streamBody(requestOf(sourceOf([new Uint8Array(10)], stats), { 'content-length': '500' }), { maxBytes: 100 }),
      ),
    { code: 'payload_too_large' },
  );
  assert.equal(stats.pulled, 0);
});

test('a malformed declared length is bad_input', async () => {
  await assert.rejects(
    () => drain(streamBody(requestOf(sourceOf([]), { 'content-length': '12abc' }), { maxBytes: 100 })),
    { code: 'bad_input' },
  );
});

test('read-ahead stays within two chunks under a slow consumer', async () => {
  const stats = {};
  const chunks = Array.from({ length: 20 }, () => new Uint8Array(64 * KIB));
  let consumed = 0;
  for await (const _chunk of streamBody(requestOf(sourceOf(chunks, stats)), { maxBytes: 64 * KIB * 40 })) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    consumed += 1;
    assert.ok(stats.pulled - consumed <= 2, `pulled ${stats.pulled} while consumed ${consumed}`);
  }
  assert.equal(consumed, 20);
});

test('an abort mid-stream throws an AbortError and cancels the source', async () => {
  const stats = {};
  const controller = new AbortController();
  let i = 0;
  const stream = new ReadableStream(
    {
      async pull(c) {
        if (i >= 10) return c.close();
        // Pause so an abort during consumption always wins the next race.
        await new Promise((resolve) => setTimeout(resolve, 2));
        stats.pulled = (stats.pulled ?? 0) + 1;
        c.enqueue(new Uint8Array(64 * KIB));
        i += 1;
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  let got = 0;
  await assert.rejects(
    async () => {
      for await (const _chunk of streamBody(requestOf(stream), {
        maxBytes: 10 * 1024 * KIB,
        signal: controller.signal,
      })) {
        got += 1;
        if (got === 2) controller.abort();
      }
    },
    (error) => error.name === 'AbortError',
  );
  assert.equal(stats.cancelled, true);
});

test('an already aborted signal throws before reading', async () => {
  const stats = {};
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      drain(streamBody(requestOf(sourceOf([new Uint8Array(1)], stats)), { maxBytes: 10, signal: controller.signal })),
    (error) => error.name === 'AbortError',
  );
  assert.equal(stats.pulled, 0);
});

test('a consumer that stops early cancels the source', async () => {
  const stats = {};
  const chunks = Array.from({ length: 10 }, () => new Uint8Array(64 * KIB));
  for await (const _chunk of streamBody(requestOf(sourceOf(chunks, stats)), { maxBytes: 10 * 1024 * KIB })) break;
  assert.equal(stats.cancelled, true);
});

test('a source that errors mid-stream surfaces as an AbortError', async () => {
  const broken = new ReadableStream({
    pull(controller) {
      controller.error(new Error('socket reset'));
    },
  });
  await assert.rejects(
    () => drain(streamBody(requestOf(broken), { maxBytes: 100 })),
    (error) => error.name === 'AbortError',
  );
});

test('maxBytes must be a positive integer', async () => {
  await assert.rejects(() => drain(streamBody(requestOf(sourceOf([])), {})), TypeError);
  await assert.rejects(() => drain(streamBody(requestOf(sourceOf([])), { maxBytes: 0 })), TypeError);
});
