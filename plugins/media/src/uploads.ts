import type { Plain, PluginContext } from '#sdk';
import {
  allowedTypes,
  asRecord,
  BASE64,
  CHUNK_BYTES,
  fail,
  idOf,
  MAX_BASE64,
  numberSetting,
  onlyKeys,
  type Row,
  storage,
} from './common.ts';
import { imageSize, sniffType } from './sniff.ts';

async function loadUpload(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'uploads', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `upload ${id} was not found`);
    throw error;
  }
}

async function discard(ctx: PluginContext, row: Row): Promise<void> {
  if (typeof row.storage_upload_id === 'string') {
    await storage(ctx, 'abortUpload', { upload_id: row.storage_upload_id }).catch(() => undefined);
  }
  await ctx.sdk.data
    .update({ table: 'uploads', id: row.id, patch: { status: 'aborted' }, expected_version: row.version })
    .catch(() => undefined);
}

export async function beginUpload(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body) ?? {};
  onlyKeys(body, ['is_private'], 'body');
  if (body.is_private !== undefined && typeof body.is_private !== 'boolean') {
    throw fail('bad_input', 'is_private must be a boolean');
  }
  const row = (await ctx.sdk.data.insert({
    table: 'uploads',
    row: {
      storage_upload_id: null,
      is_private: body.is_private === true,
      content_type: null,
      received: 0,
      status: 'open',
    },
  })) as Row;
  return { status: 201, body: { upload_id: row.id, chunk_bytes: CHUNK_BYTES } };
}

export async function writeChunk(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['offset', 'content_base64'], 'body');
  const offset = body.offset;
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    throw fail('bad_input', 'offset must be a non-negative integer');
  }
  const text = body.content_base64;
  if (typeof text !== 'string' || text === '' || text.length > MAX_BASE64 || !BASE64.test(text)) {
    throw fail('bad_input', 'content_base64 is not valid');
  }
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length === 0 || bytes.length > CHUNK_BYTES) {
    throw fail('bad_input', `a chunk carries 1 to ${CHUNK_BYTES} bytes`);
  }
  const row = await loadUpload(ctx, id);
  if (row.status !== 'open') throw fail('conflict', 'the upload is not open', { status: String(row.status) });
  const received = Number(row.received);
  if (offset !== received) throw fail('conflict', 'the offset does not equal the bytes received', { received });
  const limit = await numberSetting(ctx, 'max_bytes', 10_485_760, 1, 104_857_600);
  if (received + bytes.length > limit) {
    await discard(ctx, row);
    throw fail('payload_too_large', `the file is over the limit of ${limit} bytes`, { limit });
  }
  let storageId = typeof row.storage_upload_id === 'string' ? row.storage_upload_id : null;
  let contentType = typeof row.content_type === 'string' ? row.content_type : null;
  if (offset === 0) {
    const type = sniffType(bytes);
    if (type === null || !(await allowedTypes(ctx)).has(type)) {
      await discard(ctx, row);
      throw fail('bad_input', 'only files of an allowed type can be uploaded', { reason: 'unsupported_media_type' });
    }
    const begun = (await storage(ctx, 'beginUpload', { content_type: type })) as { upload_id: string };
    storageId = begun.upload_id;
    contentType = type;
  }
  try {
    await storage(ctx, 'writeChunk', { upload_id: storageId, offset, content_base64: text });
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') {
      await discard(ctx, row);
      throw fail('conflict', 'the storage upload was lost; start the upload again');
    }
    throw error;
  }
  const updated = (await ctx.sdk.data.update({
    table: 'uploads',
    id,
    patch: { storage_upload_id: storageId, content_type: contentType, received: received + bytes.length },
    expected_version: row.version,
  })) as Row;
  return { status: 200, body: { received: Number(updated.received) } };
}

export async function completeUpload(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const row = await loadUpload(ctx, id);
  if (row.status !== 'open') throw fail('conflict', 'the upload is not open', { status: String(row.status) });
  const received = Number(row.received);
  if (received <= 0) throw fail('bad_input', 'the upload has no bytes yet');
  const storageId = typeof row.storage_upload_id === 'string' ? row.storage_upload_id : null;
  if (storageId === null) throw fail('bad_input', 'the upload has no bytes yet');
  const contentType = typeof row.content_type === 'string' ? row.content_type : null;
  if (contentType === null) throw fail('bad_input', 'the upload has no type');

  const committed = (await storage(ctx, 'commitUpload', {
    upload_id: storageId,
    expected_size: received,
  })) as { path: string; size: number; etag: string };

  const headChunk = (await storage(ctx, 'readChunk', {
    path: committed.path,
    offset: 0,
    length: 64,
  })) as { content_base64: string };
  const head = Buffer.from(headChunk.content_base64, 'base64');
  const sniffed = sniffType(head);
  if (sniffed !== contentType) {
    await storage(ctx, 'delete', { path: committed.path }).catch(() => undefined);
    await discard(ctx, row);
    throw fail('bad_input', 'the stored bytes do not match the recorded type', { reason: 'type_changed' });
  }
  const size = imageSize(contentType, head);
  const width = size?.width ?? null;
  const height = size?.height ?? null;

  let asset: Row;
  try {
    const written = await ctx.sdk.data.batch({
      operations: [
        {
          op: 'insert',
          table: 'assets',
          row: {
            storage_path: committed.path,
            content_type: contentType,
            size: committed.size,
            etag: committed.etag,
            is_private: row.is_private === true,
            alt_text: null,
            width,
            height,
            variant_status: null,
          },
        },
        {
          op: 'update',
          table: 'uploads',
          id,
          patch: { status: 'done' },
          expected_version: row.version,
        },
      ],
    });
    asset = written.results[0] as Row;
  } catch (error) {
    await storage(ctx, 'delete', { path: committed.path }).catch(() => undefined);
    throw error;
  }

  await ctx.sdk.audit.record({
    action: 'media.asset_stored',
    target: String(asset.id),
    details: { content_type: contentType, size: committed.size, is_private: row.is_private === true },
  });

  return {
    status: 201,
    body: {
      id: String(asset.id),
      content_type: contentType,
      size: committed.size,
      is_private: row.is_private === true,
      width,
      height,
    },
  };
}

export async function abortUpload(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  let row: Row;
  try {
    row = await loadUpload(ctx, id);
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') return { status: 200, body: { aborted: false } };
    throw error;
  }
  if (row.status !== 'open') return { status: 200, body: { aborted: false } };
  await discard(ctx, row);
  return { status: 200, body: { aborted: true } };
}

export async function sweepUploads(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const ttl = await numberSetting(ctx, 'upload_ttl_seconds', 3600, 0, 604_800);
  const cutoff = Date.now() - ttl * 1000;
  let aborted = 0;
  let cursor: string | null = null;
  for (;;) {
    const page = await ctx.sdk.data.list({
      table: 'uploads',
      where: { status: 'open' },
      limit: 100,
      ...(cursor !== null ? { cursor } : {}),
    });
    for (const item of page.items) {
      const row = item as Row;
      const updated = Date.parse(String(row.updated_at));
      if (ttl === 0 || (!Number.isNaN(updated) && updated < cutoff)) {
        await discard(ctx, row);
        aborted += 1;
      }
    }
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }
  return { aborted };
}
