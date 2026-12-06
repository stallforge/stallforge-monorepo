// The layer's own body handling: a cap that counts bytes as they arrive, strict JSON, a key filter, the canonical hash.
import { createHash } from 'node:crypto';
import { HttpError } from './errors.mjs';

const tooLarge = (limit) =>
  new HttpError('payload_too_large', `The request body is over the limit of ${limit} bytes.`, {
    details: { limit },
    headers: { connection: 'close' },
  });

export const STREAM_CHUNK_BYTES = 262_144;

function checkDeclared(request, limit) {
  const declared = request.headers.get('content-length');
  if (declared === null) return;
  if (!/^[0-9]{1,12}$/.test(declared)) throw new HttpError('bad_input', 'Content-Length is not a number.');
  if (Number(declared) > limit) throw tooLarge(limit);
}

export async function readBody(request, limit) {
  checkDeclared(request, limit);
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

const abortError = (message = 'The request body was cut off.') => new DOMException(message, 'AbortError');

/**
 * The request body as an async iterator of chunks of at most chunkBytes. Bytes are counted as they arrive; the chunk that
 * would take the total over maxBytes is never delivered, the source is cancelled and the iterator fails payload_too_large.
 * It reads only when the consumer asks for the next chunk, so a slow consumer slows the socket. A disconnect, an abort or a
 * source error ends it with an AbortError. Leaving the loop early cancels the source.
 */
export async function* streamBody(
  request,
  { maxBytes, chunkBytes = STREAM_CHUNK_BYTES, signal = request.signal } = {},
) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1)
    throw new TypeError('streamBody needs an integer maxBytes of 1 or more');
  checkDeclared(request, maxBytes);
  if (request.body === null) return;
  if (signal?.aborted) throw abortError();
  const reader = request.body.getReader();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  aborted.catch(() => undefined);
  let finished = false;
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw abortError();
      let step;
      try {
        step = await Promise.race([reader.read(), aborted]);
      } catch (error) {
        throw error?.name === 'AbortError' ? error : abortError();
      }
      if (step.done) {
        finished = true;
        return;
      }
      const { value } = step;
      total += value.byteLength;
      if (total > maxBytes) throw tooLarge(maxBytes);
      for (let at = 0; at < value.byteLength; at += chunkBytes) yield value.subarray(at, at + chunkBytes);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!finished) await reader.cancel().catch(() => undefined);
  }
}

function assertNoPoisonKeys(value, depth = 0) {
  if (value === null || typeof value !== 'object') return;
  if (depth > 64) throw new HttpError('bad_input', 'The body is nested too deeply.');
  for (const key of Array.isArray(value) ? value.keys() : Object.keys(value)) {
    if (key === '__proto__') throw new HttpError('bad_input', 'The body contains a forbidden key.');
    assertNoPoisonKeys(value[key], depth + 1);
  }
}

export function parseJsonBody(bytes, contentType) {
  const [type, ...params] = (contentType ?? '').split(';').map((p) => p.trim().toLowerCase());
  if (type !== 'application/json' || params.some((p) => p !== '' && p !== 'charset=utf-8')) {
    throw new HttpError('bad_input', 'The Content-Type must be application/json (UTF-8).');
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError('bad_input', 'The body is not valid UTF-8 JSON.');
  }
  assertNoPoisonKeys(value);
  return value;
}

const canonicalize = (value) =>
  Array.isArray(value)
    ? value.map(canonicalize)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonicalize(value[k])]),
        )
      : value;

// SHA-256 (lowercase hex) of the body as key-sorted JSON; a missing body hashes as null.
export const canonicalBodyHash = (body) =>
  createHash('sha256')
    .update(JSON.stringify(canonicalize(body === undefined ? null : body)))
    .digest('hex');
