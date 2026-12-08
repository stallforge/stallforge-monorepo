// Single-file plugin bundle: one gzip stream with a header and the raw file bytes.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { checkFilePath, LIMITS } from './index-format.mjs';

const MAGIC = 'PLUGIN-BUNDLE 1';
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * Packs verified files into one gzip file. Paths follow the shared file policy.
 * @param {Array<{ path: string, bytes: Uint8Array }>} files
 * @returns {Buffer}
 */
export function packBundle(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > LIMITS.maxFiles) {
    throw new TypeError(`a bundle holds 1 to ${LIMITS.maxFiles} files`);
  }
  const ordered = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const seen = new Set();
  const seenLower = new Set();
  let total = 0;
  for (const file of ordered) {
    if (!checkFilePath(file.path)) {
      throw new TypeError(`${String(file.path).slice(0, 100)} is not allowed in a bundle`);
    }
    if (seen.has(file.path) || seenLower.has(file.path.toLowerCase())) {
      throw new TypeError(`${file.path} is listed twice`);
    }
    seen.add(file.path);
    seenLower.add(file.path.toLowerCase());
    if (!(file.bytes instanceof Uint8Array) || file.bytes.length > LIMITS.maxFileBytes) {
      throw new TypeError(`${file.path} is larger than ${LIMITS.maxFileBytes} bytes`);
    }
    total += file.bytes.length;
    if (total > LIMITS.maxTotalBytes) {
      throw new TypeError(`the files are larger than ${LIMITS.maxTotalBytes} bytes together`);
    }
  }
  const header = JSON.stringify({
    files: ordered.map((file) => ({
      path: file.path,
      sha256: sha(file.bytes),
      bytes: file.bytes.length,
    })),
  });
  const raw = Buffer.concat([
    Buffer.from(`${MAGIC}\n${header}\n`, 'utf8'),
    ...ordered.map((file) => Buffer.from(file.bytes)),
  ]);
  return zlib.gzipSync(raw, { level: 9 });
}

/**
 * Unpacks a plugin bundle. Nothing is trusted until every check passes.
 * @param {Buffer | Uint8Array} buffer
 * @returns {{ ok: true, files: Array<{ path: string, bytes: Buffer }>, header: any } | { ok: false, reason: string, detail: string }}
 */
export function unpackBundle(buffer) {
  let raw;
  try {
    raw = zlib.gunzipSync(buffer, { maxOutputLength: LIMITS.maxTotalBytes + 65536 });
  } catch (error) {
    const err = /** @type {{ code?: string }} */ (error);
    return {
      ok: false,
      reason: err?.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'not_gzip',
      detail: 'the file is not a plugin bundle',
    };
  }
  const first = raw.indexOf(10);
  if (first === -1 || raw.subarray(0, first).toString('utf8') !== MAGIC) {
    return { ok: false, reason: 'bad_format', detail: 'missing bundle marker' };
  }
  const second = raw.indexOf(10, first + 1);
  if (second === -1 || second - first > 65536) {
    return { ok: false, reason: 'bad_header', detail: 'header line is missing or too long' };
  }
  let header;
  try {
    header = JSON.parse(raw.subarray(first + 1, second).toString('utf8'));
  } catch {
    return { ok: false, reason: 'bad_header', detail: 'header is not JSON' };
  }
  if (!Array.isArray(header?.files) || header.files.length === 0 || header.files.length > LIMITS.maxFiles) {
    return { ok: false, reason: 'bad_header', detail: 'header lists no files or too many' };
  }
  const seen = new Set();
  const seenLower = new Set();
  const files = [];
  let offset = second + 1;
  let total = 0;
  for (const item of header.files) {
    if (!checkFilePath(item?.path)) {
      return { ok: false, reason: 'file_not_allowed', detail: String(item?.path).slice(0, 100) };
    }
    if (seen.has(item.path) || seenLower.has(String(item.path).toLowerCase())) {
      return { ok: false, reason: 'duplicate_path', detail: item.path };
    }
    seen.add(item.path);
    seenLower.add(String(item.path).toLowerCase());
    if (!Number.isInteger(item.bytes) || item.bytes < 0 || item.bytes > LIMITS.maxFileBytes) {
      return { ok: false, reason: 'length_mismatch', detail: item.path };
    }
    total += item.bytes;
    if (total > LIMITS.maxTotalBytes || offset + item.bytes > raw.length) {
      return {
        ok: false,
        reason: total > LIMITS.maxTotalBytes ? 'too_large' : 'file_missing',
        detail: item.path,
      };
    }
    const bytes = raw.subarray(offset, offset + item.bytes);
    if (sha(bytes) !== item.sha256) {
      return { ok: false, reason: 'hash_mismatch', detail: item.path };
    }
    files.push({ path: item.path, bytes: Buffer.from(bytes) });
    offset += item.bytes;
  }
  if (offset !== raw.length) {
    return { ok: false, reason: 'file_extra', detail: 'bytes follow the last listed file' };
  }
  return { ok: true, files, header };
}
