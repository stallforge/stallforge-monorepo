// Serve a stored file by id. Paths never come from the request: only the stored storage_ref reaches the provider.
import { HttpError } from '../http/errors.mjs';

export const STREAM_CHUNK_BYTES = 262_144;
export const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SVG = 'image/svg+xml';
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'";
const NOT_FOUND = () => new HttpError('not_found', 'The file was not found.');

/**
 * @param {{ storage: { call(handler: string, input: object): Promise<any> }, ref: string, size: number, chunkBytes?: number, signal?: AbortSignal }} input
 */
export function streamFile({ storage, ref, size, chunkBytes = STREAM_CHUNK_BYTES, signal }) {
  let offset = 0;
  let cancelled = false;
  return new ReadableStream(
    {
      async pull(controller) {
        if (cancelled || (signal?.aborted ?? false)) {
          controller.error(new DOMException('The download was cancelled.', 'AbortError'));
          return;
        }
        if (offset >= size) {
          controller.close();
          return;
        }
        const length = Math.min(chunkBytes, size - offset);
        let out;
        try {
          out = await storage.call('readChunk', { path: ref, offset, length });
        } catch (error) {
          controller.error(error);
          return;
        }
        const bytes = Buffer.from(out.content_base64, 'base64');
        if (bytes.byteLength === 0 && offset < size) {
          controller.error(new HttpError('not_found', 'The file was not found.'));
          return;
        }
        if (bytes.byteLength > length) {
          controller.error(new HttpError('internal_error', 'The storage provider returned too many bytes.'));
          return;
        }
        offset += bytes.byteLength;
        controller.enqueue(bytes);
        if (offset >= size) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 1 },
  );
}

/**
 * @param {{ id: unknown, load: (id: string) => Promise<{ content_type: string, size: number, storage_ref: string } | null>, storage: { call(handler: string, input: object): Promise<any> }, signal?: AbortSignal }} input
 */
export async function serveFile({ id, load, storage, signal }) {
  if (typeof id !== 'string' || !FILE_ID.test(id)) throw NOT_FOUND();
  const row = await load(id);
  if (row === null) throw NOT_FOUND();
  const headers = {
    'content-type': row.content_type,
    'content-length': String(row.size),
    'cache-control': 'public, max-age=3600',
    'x-content-type-options': 'nosniff',
  };
  if (row.content_type === SVG) {
    headers['content-security-policy'] = SVG_CSP;
    headers['content-disposition'] = 'attachment; filename="image.svg"';
  }
  return {
    status: 200,
    headers,
    stream: streamFile({ storage, ref: row.storage_ref, size: row.size, signal }),
  };
}
