import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSlotSuite } from '#sdk/slot-suites';
import { createHandlers } from '../src/index.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = {
  setSetting(plugin: string, key: string, value: unknown): void | Promise<void>;
};

let root = '';
let outside = '';
let handlers: ReturnType<typeof createHandlers>;

const ctx = (settings: Record<string, unknown>) => ({
  sdk: { settings: { get: async (key: string) => settings[key] ?? null } },
});
const call = (
  name: keyof ReturnType<typeof createHandlers>,
  input: Record<string, unknown>,
  settings: Record<string, unknown> = { root, max_bytes: 10 * 1024 * 1024 },
) => {
  const handler = handlers[name];
  if (typeof handler !== 'function' || handler.length < 2) throw new Error(`handler ${String(name)} is not callable`);
  return (handler as (input: Record<string, unknown>, c: unknown) => Promise<unknown>)(input, ctx(settings));
};
const b64 = (buffer: Buffer) => buffer.toString('base64');
const code = (expected: string) => (error: { code?: string }) => error.code === expected;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'file-local-root-'));
  outside = await mkdtemp(path.join(tmpdir(), 'file-local-out-'));
  handlers = createHandlers();
});
afterEach(async () => {
  await handlers.disposeUploads();
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const upload = async (parts: Buffer[]) => {
  const begun = (await call('beginUpload', { content_type: 'image/png' })) as { upload_id: string };
  let offset = 0;
  for (const part of parts) {
    const written = (await call('writeChunk', {
      upload_id: begun.upload_id,
      offset,
      content_base64: b64(part),
    })) as { received: number };
    offset += part.length;
    assert.equal(written.received, offset);
  }
  return { upload_id: begun.upload_id, offset };
};

describe('streaming upload', () => {
  test('two chunks commit under hash2/digest-id and read back equal; the etag is the digest', async () => {
    const parts = [randomBytes(100_000), randomBytes(50_000)];
    const { upload_id, offset } = await upload(parts);
    const done = (await call('commitUpload', { upload_id, expected_size: offset })) as {
      path: string;
      size: number;
      etag: string;
    };
    const whole = Buffer.concat(parts);
    const digest = createHash('sha256').update(whole).digest('hex');
    assert.equal(done.size, whole.length);
    assert.equal(done.etag, digest);
    assert.match(done.path, new RegExp(`^${digest.slice(0, 2)}/${digest}-[A-Za-z0-9_-]{22}$`));
    const read = (await call('readChunk', { path: done.path, offset: 0, length: 262_144 })) as {
      content_base64: string;
      size: number;
      etag: string;
    };
    assert.ok(Buffer.from(read.content_base64, 'base64').equals(whole));
    assert.equal(read.size, whole.length);
    assert.equal(read.etag, digest);
    const tail = (await call('readChunk', { path: done.path, offset: whole.length, length: 10 })) as {
      content_base64: string;
      size: number;
    };
    assert.equal(tail.content_base64, '');
    assert.equal(tail.size, whole.length);
    assert.deepEqual(await readdir(path.join(root, '.tmp')), []);
  });

  test('an offset that does not equal the bytes received fails and leaves the upload usable', async () => {
    const begun = (await call('beginUpload', {})) as { upload_id: string };
    await call('writeChunk', { upload_id: begun.upload_id, offset: 0, content_base64: b64(Buffer.alloc(10)) });
    await assert.rejects(
      () => call('writeChunk', { upload_id: begun.upload_id, offset: 5, content_base64: b64(Buffer.alloc(10)) }),
      code('bad_input'),
    );
    await assert.rejects(
      () => call('writeChunk', { upload_id: begun.upload_id, offset: 20, content_base64: b64(Buffer.alloc(10)) }),
      code('bad_input'),
    );
    const ok = (await call('writeChunk', {
      upload_id: begun.upload_id,
      offset: 10,
      content_base64: b64(Buffer.alloc(10)),
    })) as { received: number };
    assert.equal(ok.received, 20);
  });

  test('past max_bytes the write fails and the temp file is removed', async () => {
    const settings = { root, max_bytes: 1000 };
    const begun = (await call('beginUpload', {}, settings)) as { upload_id: string };
    await assert.rejects(
      () =>
        call(
          'writeChunk',
          { upload_id: begun.upload_id, offset: 0, content_base64: b64(Buffer.alloc(2000)) },
          settings,
        ),
      code('payload_too_large'),
    );
    assert.deepEqual(await readdir(path.join(root, '.tmp')), []);
    await assert.rejects(() => call('commitUpload', { upload_id: begun.upload_id }, settings), code('not_found'));
  });

  test('abort removes the temp file; commit on an unknown id is not_found; a wrong expected_size is bad_input', async () => {
    const { upload_id } = await upload([Buffer.alloc(10)]);
    assert.deepEqual(await call('abortUpload', { upload_id }), { aborted: true });
    assert.deepEqual(await call('abortUpload', { upload_id }), { aborted: false });
    assert.deepEqual(await readdir(path.join(root, '.tmp')), []);
    await assert.rejects(() => call('commitUpload', { upload_id: 'nope' }), code('not_found'));
    const second = await upload([Buffer.alloc(10)]);
    await assert.rejects(
      () => call('commitUpload', { upload_id: second.upload_id, expected_size: 11 }),
      code('bad_input'),
    );
  });

  test('readChunk length is capped at 256 KiB and an unknown path is not_found', async () => {
    const { upload_id } = await upload([randomBytes(300_000)]);
    const done = (await call('commitUpload', { upload_id })) as { path: string };
    const read = (await call('readChunk', { path: done.path, offset: 0, length: 10_000_000 })) as {
      content_base64: string;
    };
    assert.equal(Buffer.from(read.content_base64, 'base64').length, 262_144);
    await assert.rejects(() => call('readChunk', { path: 'ab/missing', offset: 0, length: 10 }), code('not_found'));
  });
});

describe('path attacks', () => {
  const attacks = [
    '../x',
    'a/../../x',
    '/etc/passwd',
    'a\\b',
    'a\0b',
    '.tmp/x',
    './x',
    'a//b',
    '',
    'a/./b',
    'x'.repeat(600),
  ];
  test('a hostile key is bad_input on put, readChunk and delete', async () => {
    for (const key of attacks) {
      await assert.rejects(
        () => call('put', { path: key, content_base64: '' }),
        code('bad_input'),
        JSON.stringify(key),
      );
      await assert.rejects(
        () => call('readChunk', { path: key, offset: 0, length: 1 }),
        code('bad_input'),
        JSON.stringify(key),
      );
      await assert.rejects(() => call('delete', { path: key }), code('bad_input'), JSON.stringify(key));
    }
  });

  test('a link inside the root that points outside is refused for read and for write', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'top secret');
    await mkdir(root, { recursive: true });
    await symlink(outside, path.join(root, 'link'));
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'file-link'));
    await assert.rejects(
      () => call('readChunk', { path: 'link/secret.txt', offset: 0, length: 10 }),
      code('bad_input'),
    );
    await assert.rejects(() => call('readChunk', { path: 'file-link', offset: 0, length: 10 }), code('bad_input'));
    await assert.rejects(
      () => call('put', { path: 'link/new.txt', content_base64: b64(Buffer.from('x')) }),
      code('bad_input'),
    );
    assert.deepEqual(await readdir(outside), ['secret.txt']);
  });

  test('a dangling link at the target is refused instead of followed', async () => {
    await mkdir(root, { recursive: true });
    await symlink(path.join(outside, 'not-yet'), path.join(root, 'dangling'));
    await assert.rejects(
      () => call('put', { path: 'dangling', content_base64: b64(Buffer.from('x')) }),
      code('bad_input'),
    );
    assert.deepEqual(await readdir(outside), []);
  });
});

describe('configuration', () => {
  test('a missing root is not_configured', async () => {
    await assert.rejects(() => call('beginUpload', {}, {}), code('not_configured'));
  });
});

test('the file-storage slot suite passes against this plugin', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'file-local-suite-'));
  try {
    const report = await runSlotSuite('file-storage', dir, {
      scanProfile: 'storage',
      allowRelative: true,
      afterLoad: async (loaded, fixture) => {
        const name = (loaded as { plugin: { name: string } }).plugin.name;
        const host = (fixture as { host: Host }).host;
        await host.setSetting(name, 'root', rootDir);
        await host.setSetting(name, 'max_bytes', 10 * 1024 * 1024);
      },
    });
    const failed = report.results.filter((item) => item.status !== 'pass');
    assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
    assert.equal(report.ok, true);
    assert.ok(report.results.length > 0);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
