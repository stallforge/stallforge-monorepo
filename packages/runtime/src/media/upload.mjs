// Streaming upload: decide the type from the first bytes, then forward bounded chunks to the file-storage provider.
import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.mjs';
import { looksLikeSvg, sniffRaster } from './sniff.mjs';

export const WRITE_CHUNK_BYTES = 262_144;
export const SNIFF_BYTES = 1024;
export const UNSUPPORTED_REASON = 'unsupported_media_type';
const SVG = 'image/svg+xml';

const unsupported = () =>
  new HttpError('bad_input', 'Only image files of an allowed type can be uploaded.', {
    details: { reason: UNSUPPORTED_REASON },
  });

/** The type the first bytes show, when the settings allow it. */
export function decideType(head, { allowedTypes, allowSvg }) {
  const allowed = new Set(allowedTypes);
  const raster = sniffRaster(head);
  if (raster !== null) return allowed.has(raster) ? raster : null;
  if (allowSvg === true && allowed.has(SVG) && looksLikeSvg(head)) return SVG;
  return null;
}

async function* replay(held, iterator) {
  for (const chunk of held) yield chunk;
  for (;;) {
    const next = await iterator.next();
    if (next.done) return;
    yield next.value;
  }
}

async function collectHead(iterator) {
  const held = [];
  let size = 0;
  while (size < SNIFF_BYTES) {
    const next = await iterator.next();
    if (next.done) break;
    held.push(next.value);
    size += next.value.byteLength;
  }
  const head = Buffer.concat(held.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).subarray(
    0,
    SNIFF_BYTES,
  );
  return { held, head, size };
}

/**
 * @param {object} input
 * @param {AsyncIterable<Uint8Array>} input.chunks
 * @param {{ call(handler: string, input: object): Promise<any> }} input.storage
 * @param {{ allowedTypes: string[], allowSvg: boolean, maxBytes: number }} input.policy
 * @param {() => string} input.newId
 * @param {(row: object) => Promise<void>} input.record
 */
export async function uploadStream({ chunks, storage, policy, newId, record }) {
  const iterator = chunks[Symbol.asyncIterator]();
  let uploadId = null;
  let committed = null;
  try {
    const { held, head, size: headSize } = await collectHead(iterator);
    if (headSize === 0) throw new HttpError('bad_input', 'The upload is empty.');
    const contentType = decideType(head, policy);
    if (contentType === null) throw unsupported();

    ({ upload_id: uploadId } = await storage.call('beginUpload', { content_type: contentType }));
    const hash = createHash('sha256');
    let offset = 0;
    for await (const chunk of replay(held, iterator)) {
      for (let at = 0; at < chunk.byteLength; at += WRITE_CHUNK_BYTES) {
        const part = chunk.subarray(at, at + WRITE_CHUNK_BYTES);
        if (offset + part.byteLength > policy.maxBytes) {
          throw new HttpError('payload_too_large', `The file is over the limit of ${policy.maxBytes} bytes.`, {
            details: { limit: policy.maxBytes },
          });
        }
        const { received } = await storage.call('writeChunk', {
          upload_id: uploadId,
          offset,
          content_base64: Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64'),
        });
        offset += part.byteLength;
        if (received !== offset)
          throw new HttpError('internal_error', 'The storage provider lost track of the upload.');
        hash.update(part);
      }
    }
    committed = await storage.call('commitUpload', { upload_id: uploadId, expected_size: offset });
    uploadId = null;
    const id = newId();
    try {
      await record({
        id,
        content_type: contentType,
        size: offset,
        sha256: hash.digest('hex'),
        storage_ref: committed.path,
      });
    } catch (error) {
      await storage.call('delete', { path: committed.path }).catch(() => undefined);
      throw error;
    }
    return { id, content_type: contentType, size: offset };
  } catch (error) {
    if (uploadId !== null) await storage.call('abortUpload', { upload_id: uploadId }).catch(() => undefined);
    try {
      await iterator.return?.();
    } catch {
      // ignore
    }
    throw error;
  }
}
