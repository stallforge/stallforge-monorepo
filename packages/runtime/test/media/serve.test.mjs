import assert from 'node:assert/strict';
import test from 'node:test';
import { FILE_ID, serveFile, streamFile } from '../../src/media/serve.mjs';

const KIB = 1024;
const ID = '0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const bytes = Buffer.from(Array.from({ length: 600 * KIB }, (_, i) => i % 251));
const row = { id: ID, content_type: 'image/png', size: bytes.length, storage_ref: 'ab/ref-1' };

function storageOf(data = bytes) {
  const reads = [];
  return {
    reads,
    async call(handler, input) {
      assert.equal(handler, 'readChunk');
      reads.push(input);
      if (input.path !== 'ab/ref-1') throw Object.assign(new Error('x'), { code: 'not_found' });
      const part = data.subarray(input.offset, input.offset + input.length);
      return { content_base64: part.toString('base64'), size: data.length, etag: 'e', content_type: null };
    },
  };
}
const load = (rows) => async (id) => rows.get(id) ?? null;

test('the id format accepts a uuid and refuses everything else', () => {
  assert.equal(FILE_ID.test(ID), true);
  for (const bad of ['', '../etc/passwd', 'ab/ref-1', `${ID}x`, ID.toUpperCase().replace(/-/g, ''), 'a'.repeat(300)]) {
    assert.equal(FILE_ID.test(bad), false, bad);
  }
});

test('the bytes come back in order through bounded chunks, with the stored type and headers', async () => {
  const storage = storageOf();
  const out = await serveFile({ id: ID, load: load(new Map([[ID, row]])), storage });
  assert.equal(out.status, 200);
  assert.equal(out.headers['content-type'], 'image/png');
  assert.equal(out.headers['content-length'], String(bytes.length));
  assert.equal(out.headers['cache-control'], 'public, max-age=3600');
  assert.equal(out.headers['x-content-type-options'], 'nosniff');
  assert.equal(out.headers['content-disposition'], undefined);
  const got = Buffer.from(await new Response(out.stream).arrayBuffer());
  assert.ok(got.equals(bytes));
  assert.ok(storage.reads.every((r) => r.length <= 256 * KIB));
  assert.ok(storage.reads.length >= 3);
});

test('only the stored reference reaches the provider', async () => {
  const storage = storageOf();
  const out = await serveFile({ id: ID, load: load(new Map([[ID, row]])), storage });
  await new Response(out.stream).arrayBuffer();
  assert.ok(storage.reads.every((r) => r.path === row.storage_ref));
});

test('an SVG row is an attachment under a policy that forbids scripts', async () => {
  const svgRow = { ...row, content_type: 'image/svg+xml', size: 10 };
  const out = await serveFile({
    id: ID,
    load: load(new Map([[ID, svgRow]])),
    storage: storageOf(bytes.subarray(0, 10)),
  });
  assert.equal(out.headers['content-type'], 'image/svg+xml');
  assert.equal(out.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'");
  assert.match(out.headers['content-disposition'], /^attachment/);
});

test('a malformed, an unknown and a foreign id all answer with the same not_found', async () => {
  const foreign = '0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
  const storage = storageOf();
  const errors = [];
  for (const id of ['../x', 'nope', foreign, undefined]) {
    try {
      await serveFile({ id, load: load(new Map([[ID, row]])), storage });
      assert.fail('should have failed');
    } catch (error) {
      errors.push(error);
    }
  }
  assert.ok(errors.every((e) => e.code === 'not_found' && e.status === 404));
  assert.equal(new Set(errors.map((e) => e.message)).size, 1);
  assert.equal(storage.reads.length, 0);
});

test('a row whose file has vanished from the provider answers the same not_found', async () => {
  const gone = { ...row, storage_ref: 'ab/missing' };
  const out = await serveFile({ id: ID, load: load(new Map([[ID, gone]])), storage: storageOf() }).catch((e) => e);
  const stream = out.stream ?? null;
  if (stream) await assert.rejects(() => new Response(stream).arrayBuffer());
  else assert.equal(out.code, 'not_found');
});

test('a cancelled download stops reading', async () => {
  const storage = storageOf();
  const stream = streamFile({ storage, ref: 'ab/ref-1', size: bytes.length, chunkBytes: 64 * KIB });
  const reader = stream.getReader();
  await reader.read();
  await reader.cancel();
  const seen = storage.reads.length;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(storage.reads.length, seen);
  assert.ok(seen <= 2);
});

test('an aborted signal ends the stream with an error', async () => {
  const controller = new AbortController();
  const stream = streamFile({
    storage: storageOf(),
    ref: 'ab/ref-1',
    size: bytes.length,
    chunkBytes: 64 * KIB,
    signal: controller.signal,
  });
  const reader = stream.getReader();
  await reader.read();
  controller.abort();
  await assert.rejects(() => reader.read());
});

test('a file shorter than its recorded size errors the stream instead of padding it', async () => {
  const stream = streamFile({
    storage: storageOf(bytes.subarray(0, 100)),
    ref: 'ab/ref-1',
    size: 1000,
    chunkBytes: 64 * KIB,
  });
  await assert.rejects(() => new Response(stream).arrayBuffer());
});
