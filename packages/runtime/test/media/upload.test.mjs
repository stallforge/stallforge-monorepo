import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { UNSUPPORTED_REASON, uploadStream } from '../../src/media/upload.mjs';

const KIB = 1024;
const MIB = 1024 * KIB;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const policy = (extra = {}) => ({
  allowedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  allowSvg: false,
  maxBytes: 50 * MIB,
  ...extra,
});

function fakeStorage({ delay = 0, receivedOf = (offset, length) => offset + length, failOn = null } = {}) {
  const calls = [];
  const sizes = [];
  let received = 0;
  const hash = crypto.createHash('sha256');
  return {
    calls,
    sizes,
    hash: () => hash.copy().digest('hex'),
    async call(handler, input) {
      calls.push(handler);
      if (failOn === handler) throw Object.assign(new Error('provider down'), { code: 'unavailable' });
      if (handler === 'beginUpload') return { upload_id: 'u1' };
      if (handler === 'writeChunk') {
        const bytes = Buffer.from(input.content_base64, 'base64');
        sizes.push(bytes.length);
        if (delay) await new Promise((r) => setTimeout(r, delay));
        hash.update(bytes);
        assert.equal(input.offset, received, 'offsets arrive in order');
        received += bytes.length;
        return { received: receivedOf(input.offset, bytes.length) };
      }
      if (handler === 'commitUpload') return { path: 'ab/ref', size: received, etag: 'e' };
      if (handler === 'abortUpload') return { aborted: true };
      if (handler === 'delete') return { deleted: true };
      throw new Error(`unexpected ${handler}`);
    },
  };
}
const asyncChunks = async function* (list) {
  for (const item of list) yield item;
};
const unsupported = (error) => error.code === 'bad_input' && error.details?.reason === UNSUPPORTED_REASON;
const run = (storage, chunks, extra = {}) => {
  const rows = [];
  return uploadStream({
    chunks: asyncChunks(chunks),
    storage,
    policy: policy(extra.policy),
    newId: () => 'file-1',
    record: async (row) => rows.push(row),
    ...extra.deps,
  }).then((result) => ({ result, rows }));
};

test('a PNG is accepted, stored as image/png whatever the client said, and the answer holds three fields', async () => {
  const storage = fakeStorage();
  const body = Buffer.concat([PNG, Buffer.alloc(100, 7)]);
  const { result, rows } = await run(storage, [body]);
  assert.deepEqual(result, { id: 'file-1', content_type: 'image/png', size: body.length });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content_type, 'image/png');
  assert.equal(rows[0].size, body.length);
  assert.equal(rows[0].sha256, crypto.createHash('sha256').update(body).digest('hex'));
  assert.equal(rows[0].storage_ref, 'ab/ref');
  assert.deepEqual(storage.calls, ['beginUpload', 'writeChunk', 'commitUpload']);
});

test('the type is decided across tiny chunks', async () => {
  const storage = fakeStorage();
  const body = Buffer.concat([PNG, Buffer.alloc(50)]);
  const tiny = Array.from({ length: body.length }, (_, i) => body.subarray(i, i + 1));
  const { result } = await run(storage, tiny);
  assert.equal(result.content_type, 'image/png');
  assert.equal(result.size, body.length);
});

test('HTML sent as if it were an image is refused with no storage call at all', async () => {
  const storage = fakeStorage();
  await assert.rejects(() => run(storage, [Buffer.from('<html><script>alert(1)</script></html>')]), unsupported);
  assert.deepEqual(storage.calls, []);
});

test('a text file, an empty body and too-short bytes are refused before storage', async () => {
  for (const chunks of [[Buffer.from('hello world, this is text')], [], [Buffer.from([0xff, 0xd8])]]) {
    const storage = fakeStorage();
    await assert.rejects(
      () => run(storage, chunks),
      (error) => error.code === 'bad_input',
    );
    assert.deepEqual(storage.calls, []);
  }
});

test('a raster type that is not in the allowed list is refused', async () => {
  const storage = fakeStorage();
  await assert.rejects(
    () => run(storage, [Buffer.concat([PNG, Buffer.alloc(20)])], { policy: { allowedTypes: ['image/jpeg'] } }),
    unsupported,
  );
  assert.deepEqual(storage.calls, []);
});

test('SVG needs both the opt-in and a named type; script content in a raster slot is still refused', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
  const types = ['image/png', 'image/svg+xml'];
  const refusals = [{}, { allowSvg: true }, { allowedTypes: types }];
  for (const extra of refusals) {
    const storage = fakeStorage();
    await assert.rejects(() => run(storage, [svg], { policy: extra }), unsupported);
    assert.deepEqual(storage.calls, []);
  }
  const { result } = await run(fakeStorage(), [svg], { policy: { allowSvg: true, allowedTypes: types } });
  assert.equal(result.content_type, 'image/svg+xml');
});

test('no chunk the provider receives is over 256 KiB for a 20 MiB upload, whatever size the source sends', async () => {
  const storage = fakeStorage();
  const first = Buffer.concat([PNG, Buffer.alloc(MIB - PNG.length)]);
  const chunks = [first, ...Array.from({ length: 19 }, () => Buffer.alloc(MIB, 1))];
  const { result } = await run(storage, chunks);
  assert.equal(result.size, 20 * MIB);
  assert.ok(Math.max(...storage.sizes) <= 256 * KIB, `largest ${Math.max(...storage.sizes)}`);
  assert.equal(
    storage.sizes.reduce((a, b) => a + b, 0),
    20 * MIB,
  );
});

test('a slow provider makes the reader pause: the source is never more than two chunks ahead', async () => {
  const storage = fakeStorage({ delay: 3 });
  let pulled = 0;
  async function* source() {
    yield Buffer.concat([PNG, Buffer.alloc(64 * KIB)]);
    for (let i = 0; i < 15; i += 1) {
      pulled += 1;
      yield Buffer.alloc(64 * KIB, 2);
    }
  }
  const rows = [];
  let worstLead = 0;
  const original = storage.call.bind(storage);
  storage.call = async (handler, input) => {
    if (handler === 'writeChunk') worstLead = Math.max(worstLead, pulled - storage.sizes.length);
    return original(handler, input);
  };
  await uploadStream({
    chunks: source(),
    storage,
    policy: policy(),
    newId: () => 'f',
    record: async (r) => rows.push(r),
  });
  assert.ok(worstLead <= 2, `lead ${worstLead}`);
});

test('over the size limit fails payload_too_large, aborts the upload and never commits', async () => {
  const storage = fakeStorage();
  const chunks = [Buffer.concat([PNG, Buffer.alloc(1000)]), Buffer.alloc(5000, 1)];
  await assert.rejects(() => run(storage, chunks, { policy: { maxBytes: 3000 } }), { code: 'payload_too_large' });
  assert.ok(storage.calls.includes('abortUpload'));
  assert.ok(!storage.calls.includes('commitUpload'));
});

test('a disconnect mid-upload aborts the stored upload and rethrows', async () => {
  const storage = fakeStorage();
  async function* source() {
    yield Buffer.concat([PNG, Buffer.alloc(2000)]);
    throw new DOMException('gone', 'AbortError');
  }
  await assert.rejects(
    () => uploadStream({ chunks: source(), storage, policy: policy(), newId: () => 'f', record: async () => {} }),
    (error) => error.name === 'AbortError',
  );
  assert.ok(storage.calls.includes('beginUpload'));
  assert.ok(storage.calls.includes('abortUpload'));
  assert.ok(!storage.calls.includes('commitUpload'));
});

test('a provider that reports the wrong byte count fails and aborts', async () => {
  const storage = fakeStorage({ receivedOf: () => 1 });
  await assert.rejects(() => run(storage, [Buffer.concat([PNG, Buffer.alloc(100)])]));
  assert.ok(storage.calls.includes('abortUpload'));
});

test('a provider failure on begin or commit surfaces its listed code', async () => {
  await assert.rejects(() => run(fakeStorage({ failOn: 'beginUpload' }), [Buffer.concat([PNG, Buffer.alloc(40)])]), {
    code: 'unavailable',
  });
  const storage = fakeStorage({ failOn: 'commitUpload' });
  await assert.rejects(() => run(storage, [Buffer.concat([PNG, Buffer.alloc(40)])]), { code: 'unavailable' });
  assert.ok(storage.calls.includes('abortUpload'));
});

test('when the row cannot be written the stored file is deleted', async () => {
  const storage = fakeStorage();
  await assert.rejects(() =>
    uploadStream({
      chunks: asyncChunks([Buffer.concat([PNG, Buffer.alloc(40)])]),
      storage,
      policy: policy(),
      newId: () => 'f',
      record: async () => {
        throw new Error('db down');
      },
    }),
  );
  assert.ok(storage.calls.includes('delete'));
});
