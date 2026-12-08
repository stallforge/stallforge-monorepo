// Content-addressed registry downloads: every byte is length- and hash-checked in memory before any write.
import crypto from 'node:crypto';
import { checkFilePath, LIMITS } from '#contracts/src/registry/index-format.mjs';

const HEX64 = /^[0-9a-f]{64}$/;

export class DownloadError extends Error {
  /** @param {string} code @param {string} reason @param {string} message @param {object} [details] */
  constructor(code, reason, message, details = {}) {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
    this.details = { ...details, reason };
  }
}

const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * Refuses the file list before any download when a path or size breaks policy.
 * @param {Array<{ path: string, sha256: string, bytes: number }>} files
 * @param {{ maxFiles?: number, maxFileBytes?: number, maxTotalBytes?: number }} [limits]
 */
export function assertFilePolicy(files, limits = LIMITS) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new DownloadError('conflict', 'file_not_allowed', 'the index entry lists no files', { path: null });
  }
  if (files.length > (limits.maxFiles ?? LIMITS.maxFiles)) {
    throw new DownloadError('conflict', 'file_not_allowed', 'the index entry lists too many files', {
      count: files.length,
    });
  }
  let total = 0;
  for (const file of files) {
    if (
      !checkFilePath(file?.path) ||
      !HEX64.test(file?.sha256 ?? '') ||
      !Number.isInteger(file?.bytes) ||
      file.bytes < 0
    ) {
      throw new DownloadError(
        'conflict',
        'file_not_allowed',
        `the index lists a file the policy refuses (${String(file?.path ?? '')})`,
        { path: file?.path ?? null },
      );
    }
    if (file.bytes > (limits.maxFileBytes ?? LIMITS.maxFileBytes)) {
      throw new DownloadError('conflict', 'file_not_allowed', `file ${file.path} is larger than the limit`, {
        path: file.path,
      });
    }
    total += file.bytes;
  }
  if (total > (limits.maxTotalBytes ?? LIMITS.maxTotalBytes)) {
    throw new DownloadError('conflict', 'file_not_allowed', 'the indexed files exceed the total byte limit', {
      bytes: total,
    });
  }
}

/**
 * Fetches each file through blobUrl, checks length while reading and sha256 afterwards, keeps everything in memory.
 * @param {{
 *   registry: { url: string } | string,
 *   entry: { files: Array<{ path: string, sha256: string, bytes: number }> },
 *   fetchBytes: (args: { url: string, maxBytes?: number, timeoutMs?: number }) => Promise<{ status: number, bytes: Buffer }>,
 *   blobUrl: (registry: any, sha256: string) => string,
 *   limits?: typeof LIMITS,
 * }} input
 */
export async function downloadBundle({ registry, entry, fetchBytes, blobUrl, limits = LIMITS }) {
  const files = entry?.files ?? [];
  assertFilePolicy(files, limits);
  /** @type {Array<{ path: string, bytes: Buffer }>} */
  const out = [];
  let total = 0;
  for (const file of files) {
    const url = blobUrl(registry, file.sha256);
    let fetched;
    try {
      fetched = await fetchBytes({
        url,
        maxBytes: Math.min(file.bytes, limits.maxFileBytes ?? LIMITS.maxFileBytes),
        timeoutMs: 30_000,
      });
    } catch (error) {
      throw new DownloadError(
        'conflict',
        'registry_unavailable',
        `could not download ${file.path}: ${error instanceof Error ? error.message : 'failed'}`,
        { path: file.path },
      );
    }
    if (fetched.status !== 200 || !Buffer.isBuffer(fetched.bytes)) {
      throw new DownloadError('conflict', 'registry_unavailable', `blob for ${file.path} was not available`, {
        path: file.path,
        status: fetched?.status ?? null,
      });
    }
    if (fetched.bytes.length !== file.bytes) {
      throw new DownloadError(
        'conflict',
        'bundle_hash_mismatch',
        `file ${file.path} length ${fetched.bytes.length} does not match the indexed ${file.bytes}`,
        { path: file.path },
      );
    }
    const actual = sha256Hex(fetched.bytes);
    if (actual !== file.sha256) {
      throw new DownloadError(
        'conflict',
        'bundle_hash_mismatch',
        `file ${file.path} hash does not match the signed index`,
        { path: file.path },
      );
    }
    total += fetched.bytes.length;
    if (total > (limits.maxTotalBytes ?? LIMITS.maxTotalBytes)) {
      throw new DownloadError('conflict', 'file_not_allowed', 'downloaded bytes exceed the total limit', {
        bytes: total,
      });
    }
    out.push({ path: file.path, bytes: fetched.bytes });
  }
  return { files: out };
}
