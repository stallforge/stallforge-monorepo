// Local-disk file storage on the file-storage slot, including streaming uploads.
import { createHash, randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fail, META_SUFFIX, resolveInside, TMP_DIR, validateKey } from './paths.ts';

const READ_CHUNK_MAX = 262_144;
const WRITE_CHUNK_MAX = 1_048_576;
const MAX_OPEN_UPLOADS = 64;
const STALE_MS = 60 * 60 * 1000;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const DIGEST_NAME = /^[0-9a-f]{2}\/([0-9a-f]{64})-[A-Za-z0-9_-]{22}$/;

type Ctx = { sdk: { settings: { get(key: string): Promise<unknown> } } };
type Upload = {
  tmp: string;
  handle: FileHandle;
  received: number;
  hash: ReturnType<typeof createHash>;
  contentType: string | null;
  started: number;
};

async function config(ctx: Ctx): Promise<{ root: string; maxBytes: number }> {
  const root = await ctx.sdk.settings.get('root');
  if (typeof root !== 'string' || root === '') throw fail('not_configured', 'the root setting is not set');
  const max = await ctx.sdk.settings.get('max_bytes');
  const maxBytes = typeof max === 'number' && Number.isInteger(max) && max > 0 ? max : 10_485_760;
  await mkdir(join(root, TMP_DIR), { recursive: true });
  return { root: await realpath(root), maxBytes };
}

const etagOf = (relative: string, info: { size: number; mtimeMs: number }) =>
  DIGEST_NAME.exec(relative)?.[1] ?? `${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}`;

async function writeMeta(root: string, relative: string, contentType: string | null) {
  const metaPath = join(root, ...`${relative}${META_SUFFIX}`.split('/'));
  await mkdir(dirname(metaPath), { recursive: true });
  await writeFile(metaPath, JSON.stringify({ content_type: contentType }), { mode: 0o600 });
}

async function readMeta(root: string, relative: string): Promise<string | null> {
  try {
    const raw = await readFile(join(root, ...`${relative}${META_SUFFIX}`.split('/')), 'utf8');
    const parsed = JSON.parse(raw) as { content_type?: unknown };
    return typeof parsed.content_type === 'string' ? parsed.content_type : null;
  } catch {
    return null;
  }
}

async function walkFiles(root: string, dir: string, prefix: string, out: string[]) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === TMP_DIR && dir === root) continue;
    if (entry.name.endsWith(META_SUFFIX)) continue;
    const absolute = join(dir, entry.name);
    const relative = absolute
      .slice(root.length + 1)
      .split(/[/\\]/)
      .join('/');
    if (entry.isDirectory()) {
      await walkFiles(root, absolute, prefix, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (prefix !== '' && !relative.startsWith(prefix)) continue;
    out.push(relative);
  }
}

export function createHandlers() {
  const uploads = new Map<string, Upload>();

  async function drop(id: string, upload: Upload) {
    uploads.delete(id);
    await upload.handle.close().catch(() => undefined);
    await rm(upload.tmp, { force: true });
  }

  async function sweepStale(root: string, now: number, maxAgeMs: number) {
    const open = new Set([...uploads.values()].map((u) => u.tmp));
    let removed = 0;
    const tmpRoot = join(root, TMP_DIR);
    const names = await readdir(tmpRoot).catch(() => [] as string[]);
    for (const name of names) {
      const file = join(tmpRoot, name);
      if (open.has(file)) continue;
      const info = await stat(file).catch(() => null);
      if (info !== null && now - info.mtimeMs > maxAgeMs) {
        await rm(file, { force: true });
        removed += 1;
      }
    }
    return removed;
  }

  return {
    async beginUpload(input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      if (uploads.size >= MAX_OPEN_UPLOADS) throw fail('unavailable', 'too many uploads are open');
      if (input.path_hint !== undefined) validateKey(input.path_hint);
      const contentType = typeof input.content_type === 'string' ? input.content_type : null;
      const id = randomBytes(16).toString('base64url');
      const tmp = join(root, TMP_DIR, id);
      const handle = await open(tmp, 'wx', 0o600);
      uploads.set(id, { tmp, handle, received: 0, hash: createHash('sha256'), contentType, started: Date.now() });
      return { upload_id: id };
    },

    async writeChunk(input: Record<string, unknown>, ctx: Ctx) {
      const { maxBytes } = await config(ctx);
      const id = String(input.upload_id);
      const upload = uploads.get(id);
      if (upload === undefined) throw fail('not_found', 'no such upload');
      const { offset, content_base64: text } = input;
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0)
        throw fail('bad_input', 'offset is not valid');
      if (typeof text !== 'string' || !BASE64.test(text)) throw fail('bad_input', 'content_base64 is not valid');
      if (offset !== upload.received) throw fail('bad_input', 'the offset does not equal the bytes received so far');
      const bytes = Buffer.from(text, 'base64');
      if (bytes.length > WRITE_CHUNK_MAX) throw fail('bad_input', 'the chunk is too large');
      if (upload.received + bytes.length > maxBytes) {
        await drop(id, upload);
        throw fail('payload_too_large', 'the file is over the size limit');
      }
      await upload.handle.write(bytes, 0, bytes.length, null);
      upload.hash.update(bytes);
      upload.received += bytes.length;
      return { received: upload.received };
    },

    async commitUpload(input: Record<string, unknown>, ctx: Ctx) {
      const { root, maxBytes } = await config(ctx);
      const id = String(input.upload_id);
      const upload = uploads.get(id);
      if (upload === undefined) throw fail('not_found', 'no such upload');
      const expected = input.expected_size;
      if (expected !== undefined && expected !== upload.received)
        throw fail('bad_input', 'expected_size does not match the bytes received');
      if (upload.received > maxBytes) {
        await drop(id, upload);
        throw fail('payload_too_large', 'the file is over the size limit');
      }
      await upload.handle.sync();
      await upload.handle.close();
      const digest = upload.hash.digest('hex');
      const relative = `${digest.slice(0, 2)}/${digest}-${randomBytes(16).toString('base64url')}`;
      await mkdir(join(root, digest.slice(0, 2)), { recursive: true });
      await rename(upload.tmp, join(root, ...relative.split('/')));
      uploads.delete(id);
      await writeMeta(root, relative, upload.contentType);
      return { path: relative, size: upload.received, etag: digest };
    },

    async abortUpload(input: Record<string, unknown>, ctx: Ctx) {
      await config(ctx);
      const id = String(input.upload_id);
      const upload = uploads.get(id);
      if (upload === undefined) return { aborted: false };
      await drop(id, upload);
      return { aborted: true };
    },

    async readChunk(input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      const { offset, length } = input;
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0)
        throw fail('bad_input', 'offset is not valid');
      if (typeof length !== 'number' || !Number.isInteger(length) || length < 1)
        throw fail('bad_input', 'length is not valid');
      const relative = validateKey(input.path);
      const target = await resolveInside(root, relative);
      let handle: FileHandle;
      try {
        handle = await open(target, 'r');
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') throw fail('not_found', 'no such file');
        throw error;
      }
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw fail('not_found', 'no such file');
        const want = Math.max(0, Math.min(length, READ_CHUNK_MAX, info.size - offset));
        const buffer = Buffer.alloc(want);
        const { bytesRead } = want === 0 ? { bytesRead: 0 } : await handle.read(buffer, 0, want, offset);
        return {
          content_base64: buffer.subarray(0, bytesRead).toString('base64'),
          size: info.size,
          etag: etagOf(relative, info),
          content_type: await readMeta(root, relative),
        };
      } finally {
        await handle.close();
      }
    },

    async put(input: Record<string, unknown>, ctx: Ctx) {
      const { root, maxBytes } = await config(ctx);
      const relative = validateKey(input.path);
      const target = await resolveInside(root, relative);
      const text = input.content_base64;
      if (typeof text !== 'string' || !BASE64.test(text)) throw fail('bad_input', 'content_base64 is not valid');
      const bytes = Buffer.from(text, 'base64');
      if (bytes.length > maxBytes) throw fail('payload_too_large', 'the file is over the size limit');
      const contentType = typeof input.content_type === 'string' ? input.content_type : null;
      const tmp = join(root, TMP_DIR, randomBytes(16).toString('base64url'));
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      await mkdir(dirname(target), { recursive: true });
      await resolveInside(root, relative);
      await rename(tmp, target);
      await writeMeta(root, relative, contentType);
      const info = await stat(target);
      return { path: relative, size: info.size, etag: etagOf(relative, info) };
    },

    async get(input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      const relative = validateKey(input.path);
      const target = await resolveInside(root, relative);
      let bytes: Buffer;
      try {
        bytes = await readFile(target);
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') throw fail('not_found', 'no such file');
        throw error;
      }
      const info = await stat(target);
      return {
        content_base64: bytes.toString('base64'),
        content_type: await readMeta(root, relative),
        size: info.size,
        etag: etagOf(relative, info),
      };
    },

    async delete(input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      const relative = validateKey(input.path);
      const target = await resolveInside(root, relative);
      const info = await stat(target).catch(() => null);
      if (info === null || !info.isFile()) return { deleted: false };
      await rm(target);
      await rm(join(root, ...`${relative}${META_SUFFIX}`.split('/')), { force: true });
      return { deleted: true };
    },

    async list(input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      let safePrefix = '';
      if (typeof input.prefix === 'string' && input.prefix !== '') {
        const raw = input.prefix;
        if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || raw.split('/').includes('..')) {
          throw fail('bad_input', 'the path is not valid');
        }
        safePrefix = raw;
      } else if (input.prefix !== undefined && input.prefix !== '') {
        throw fail('bad_input', 'the path is not valid');
      }
      const limit =
        typeof input.limit === 'number' && Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 1000
          ? input.limit
          : 100;
      if (input.cursor !== undefined && input.cursor !== null && typeof input.cursor !== 'string') {
        throw fail('bad_cursor', 'cursor is not valid');
      }
      const all: string[] = [];
      await walkFiles(root, root, safePrefix, all);
      all.sort();
      let start = 0;
      if (typeof input.cursor === 'string' && input.cursor !== '') {
        const at = all.indexOf(input.cursor);
        if (at < 0) throw fail('bad_cursor', 'cursor is not valid');
        start = at + 1;
      }
      const page = all.slice(start, start + limit);
      const items = [];
      for (const path of page) {
        const info = await stat(join(root, ...path.split('/')));
        items.push({ path, size: info.size, etag: etagOf(path, info) });
      }
      const next = start + limit < all.length ? (page[page.length - 1] ?? null) : null;
      return { items, next_cursor: next };
    },

    sweepStale,

    async sweepStaleJob(_input: Record<string, unknown>, ctx: Ctx) {
      const { root } = await config(ctx);
      const removed = await sweepStale(root, Date.now(), STALE_MS);
      return { removed };
    },

    async disposeUploads() {
      for (const [id, upload] of [...uploads.entries()]) await drop(id, upload);
    },
  };
}

export const handlers = createHandlers();

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {
    await handlers.disposeUploads();
  },
};
