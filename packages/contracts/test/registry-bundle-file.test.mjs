import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { packBundle, unpackBundle } from '../src/registry/bundle-file.mjs';

const file = (path, text) => ({ path, bytes: Buffer.from(text) });
const sample = () => [
  file('index.mjs', 'export default 1;\n'),
  file('plugin.json', '{}\n'),
  file('registry-entry.json', '{}\n'),
];

function raw({ magic = 'PLUGIN-BUNDLE 1', header, chunks }) {
  return zlib.gzipSync(
    Buffer.concat([
      Buffer.from(`${magic}\n${typeof header === 'string' ? header : JSON.stringify(header)}\n`),
      ...chunks,
    ]),
  );
}
const hex = (text) => createHash('sha256').update(text).digest('hex');
const entry = (path, text) => ({ path, sha256: hex(text), bytes: Buffer.byteLength(text) });

test('three files pack and unpack to the same bytes, and packing twice gives the same file', () => {
  const first = packBundle(sample());
  assert.deepEqual(first, packBundle(sample().reverse()));
  const unpacked = unpackBundle(first);
  assert.equal(unpacked.ok, true);
  assert.deepEqual(
    unpacked.files.map((item) => item.path),
    ['index.mjs', 'plugin.json', 'registry-entry.json'],
  );
  assert.equal(unpacked.files[0].bytes.toString(), 'export default 1;\n');
});

test('a compression bomb is refused quickly and bounded', () => {
  const bomb = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024));
  const started = performance.now();
  const answer = unpackBundle(bomb);
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, 'too_large');
  assert.ok(performance.now() - started < 2000);
});

test('each broken rule answers its own reason', () => {
  const good = Buffer.from('ab');
  const cases = [
    ['not_gzip', Buffer.from('plain text')],
    ['bad_format', raw({ magic: 'OTHER 1', header: { files: [entry('a.mjs', 'ab')] }, chunks: [good] })],
    ['bad_header', raw({ header: 'not json', chunks: [] })],
    ['bad_header', raw({ header: { files: [] }, chunks: [] })],
    ['file_not_allowed', raw({ header: { files: [entry('../x.mjs', 'ab')] }, chunks: [good] })],
    ['file_not_allowed', raw({ header: { files: [entry('package.json', 'ab')] }, chunks: [good] })],
    ['file_not_allowed', raw({ header: { files: [entry('a\\b.mjs', 'ab')] }, chunks: [good] })],
    ['file_not_allowed', raw({ header: { files: [entry('.env', 'ab')] }, chunks: [good] })],
    ['duplicate_path', raw({ header: { files: [entry('a.mjs', 'ab'), entry('a.mjs', 'ab')] }, chunks: [good, good] })],
    ['duplicate_path', raw({ header: { files: [entry('A.mjs', 'ab'), entry('a.mjs', 'ab')] }, chunks: [good, good] })],
    ['file_missing', raw({ header: { files: [entry('a.mjs', 'abc')] }, chunks: [good] })],
    ['file_extra', raw({ header: { files: [entry('a.mjs', 'ab')] }, chunks: [good, Buffer.from('zz')] })],
    ['hash_mismatch', raw({ header: { files: [entry('a.mjs', 'ab')] }, chunks: [Buffer.from('ac')] })],
    [
      'length_mismatch',
      raw({
        header: { files: [{ path: 'a.mjs', sha256: hex('ab'), bytes: 1.5 }] },
        chunks: [good],
      }),
    ],
    [
      'bad_header',
      raw({
        header: `${'x'.repeat(70_000)}`,
        chunks: [],
      }),
    ],
  ];
  for (const [reason, buffer] of cases) {
    assert.equal(unpackBundle(buffer).reason, reason, reason);
  }
});

test('packBundle refuses a forbidden path', () => {
  assert.throws(() => packBundle([file('package.json', '{}')]), /not allowed/);
});
