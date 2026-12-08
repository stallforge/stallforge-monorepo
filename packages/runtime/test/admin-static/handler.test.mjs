import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAdminStatic } from '../../src/admin-static/handler.mjs';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/admin-dist');

function handle(overrides = {}) {
  return createAdminStatic({
    dir: fixtureDir,
    random: () => Buffer.from('abcdefghijklmnopqrstuv'),
    ...overrides,
  });
}

test('traversal and encoding cases answer 404 without leaving the admin directory', () => {
  const h = handle();
  const cases = [
    '..%2f..%2fetc%2fpasswd',
    '%2e%2e/secret',
    'assets/..%5c..%5cx',
    '%2fetc%2fpasswd',
    'assets/app%00.js',
    '%252e%252e/secret',
    'a'.repeat(5000),
    '../etc/passwd',
  ];
  for (const raw of cases) {
    const result = h({ pathname: `/admin/${raw}` });
    assert.equal(result.status, 404, raw);
  }
});

test('a symlink that points outside the admin directory answers 404', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-static-'));
  const outside = path.join(os.tmpdir(), `admin-outside-${process.pid}.txt`);
  try {
    fs.writeFileSync(path.join(root, 'index.html'), '<html>__CSP_NONCE__ __IMPORT_MAP__</html>');
    fs.writeFileSync(path.join(root, 'importmap.json'), '{}');
    fs.writeFileSync(outside, 'secret');
    fs.symlinkSync(outside, path.join(root, 'leak.txt'));
    const h = createAdminStatic({
      dir: root,
      random: () => Buffer.from('abcdefghijklmnopqrstuv'),
    });
    assert.equal(h({ pathname: '/admin/leak.txt' }).status, 404);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('config.json answers api_base and same_origin with no-store', () => {
  const same = handle({ apiBase: '' })({ pathname: '/admin/config.json' });
  assert.equal(same.status, 200);
  assert.equal(same.headers['cache-control'], 'no-store');
  assert.match(same.headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(same.text), { api_base: '', same_origin: true });

  const cross = handle({ apiBase: 'https://api.example.test' })({ pathname: '/admin/config.json' });
  assert.deepEqual(JSON.parse(cross.text), {
    api_base: 'https://api.example.test',
    same_origin: false,
  });
});

test('HTML shell is never cached; unknown extensions are octet-stream; Range is ignored', () => {
  const h = handle();
  const page = h({ pathname: '/admin' });
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-store');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-bin-'));
  try {
    fs.writeFileSync(path.join(root, 'index.html'), '<html>__CSP_NONCE__ __IMPORT_MAP__</html>');
    fs.writeFileSync(path.join(root, 'importmap.json'), '{}');
    fs.writeFileSync(path.join(root, 'blob.bin'), Buffer.from([1, 2, 3]));
    const bin = createAdminStatic({
      dir: root,
      random: () => Buffer.from('abcdefghijklmnopqrstuv'),
      createStream: () => Readable.from(Buffer.from([1, 2, 3])),
    });
    const asset = bin({ pathname: '/admin/blob.bin' });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers['content-type'], 'application/octet-stream');
    const ranged = bin({ pathname: '/admin/blob.bin', headers: { range: 'bytes=0-1' } });
    assert.equal(ranged.status, 200);
    assert.equal(ranged.text ?? undefined, undefined);
    assert.ok(ranged.stream);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('hashed assets get immutable cache headers', () => {
  const result = handle()({ pathname: '/admin/assets/app.3f9a1c.js' });
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'public, max-age=31536000, immutable');
});
