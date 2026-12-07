import type { Plain, PluginContext } from '#sdk';
import { asRecord, base64url, CHUNK_BYTES, fail, idOf, onlyKeys, type Row, storage } from './common.ts';

const MAX_TRANSFORM_BYTES = 700_000;
const MAX_WIDTHS = 6;
const DEFAULT_WIDTHS = [320, 640, 1280];

type MadeVariant = {
  name: string;
  path: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
};

async function widthsOf(ctx: PluginContext): Promise<number[]> {
  const raw = await ctx.sdk.settings.get('variant_widths');
  const parsed =
    typeof raw === 'string'
      ? [
          ...new Set(
            raw
              .split(',')
              .map((item) => Number(item.trim()))
              .filter((n) => Number.isInteger(n) && n >= 1 && n <= 10_000),
          ),
        ].slice(0, MAX_WIDTHS)
      : [];
  return parsed.length > 0 ? parsed : DEFAULT_WIDTHS;
}

async function readAll(ctx: PluginContext, path: string, size: number): Promise<string> {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < size; offset += CHUNK_BYTES) {
    const chunk = (await storage(ctx, 'readChunk', { path, offset, length: CHUNK_BYTES })) as {
      content_base64: string;
    };
    parts.push(Buffer.from(chunk.content_base64, 'base64'));
  }
  return Buffer.concat(parts).toString('base64');
}

async function markVariantStatus(ctx: PluginContext, asset: Row, status: string): Promise<void> {
  await ctx.sdk.data.update({
    table: 'assets',
    id: String(asset.id),
    patch: { variant_status: status },
    expected_version: asset.version,
  });
}

async function cleanup(ctx: PluginContext, made: MadeVariant[]): Promise<void> {
  for (const item of made) {
    await storage(ctx, 'delete', { path: item.path }).catch(() => undefined);
  }
}

async function replaceVariants(ctx: PluginContext, asset: Row, made: MadeVariant[]): Promise<void> {
  const old = await listVariants(ctx, String(asset.id));
  await ctx.sdk.data.batch({
    operations: [
      ...old.map((row) => ({ op: 'delete' as const, table: 'variants', id: String(row.id) })),
      ...made.map((item) => ({
        op: 'insert' as const,
        table: 'variants',
        row: {
          asset_id: String(asset.id),
          name: item.name,
          storage_path: item.path,
          content_type: item.type,
          size: item.size,
          width: item.width,
          height: item.height,
        },
      })),
      {
        op: 'update',
        table: 'assets',
        id: String(asset.id),
        patch: { variant_status: 'ready' },
        expected_version: asset.version,
      },
    ],
  });
  for (const row of old) {
    await storage(ctx, 'delete', { path: String(row.storage_path) }).catch(() => undefined);
  }
}

export async function generateVariants(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const asset = await loadAsset(ctx, id);
  if (!String(asset.content_type).startsWith('image/')) {
    throw fail('bad_input', 'only images have variants', { reason: 'not_an_image' });
  }
  if (Number(asset.size) > MAX_TRANSFORM_BYTES) {
    await markVariantStatus(ctx, asset, 'too_large');
    return { status: 200, body: { status: 'skipped', reason: 'too_large', limit: MAX_TRANSFORM_BYTES } };
  }
  const widths = await widthsOf(ctx);
  const format = (await ctx.sdk.settings.get('variant_format')) ?? 'webp';
  const source = await readAll(ctx, String(asset.storage_path), Number(asset.size));
  const made: MadeVariant[] = [];
  try {
    for (const width of widths) {
      let out: { content_base64: string; content_type: string; width: number | null; height: number | null };
      try {
        out = (await ctx.sdk.slots.call({
          slot: 'media-transform',
          handler: 'transform',
          input: {
            content_base64: source,
            content_type: String(asset.content_type),
            operations: [
              { op: 'resize', width, fit: 'contain' },
              { op: 'convert', format },
            ],
          },
        })) as typeof out;
      } catch (error) {
        const code = (error as { code?: string })?.code;
        const slot = (error as { details?: { slot?: string } })?.details?.slot;
        if (code === 'not_found' && slot === 'media-transform') {
          await cleanup(ctx, made);
          await markVariantStatus(ctx, asset, 'no_provider');
          return { status: 200, body: { status: 'skipped', reason: 'no_media_transform_provider' } };
        }
        throw error;
      }
      const path = `variants/${base64url(await ctx.sdk.crypto.random_bytes({ length: 24 }))}`;
      const stored = (await storage(ctx, 'put', {
        path,
        content_base64: out.content_base64,
        content_type: out.content_type,
      })) as { size: number };
      made.push({
        name: `w${width}`,
        path,
        type: out.content_type,
        size: stored.size,
        width: out.width,
        height: out.height,
      });
    }
    await replaceVariants(ctx, asset, made);
  } catch (error) {
    await cleanup(ctx, made);
    throw error;
  }
  return { status: 200, body: { status: 'ready', variants: made.map((item) => item.name) } };
}

const ALT_MAX = 500;
const SIDE_MAX = 100_000;

function sideOf(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > SIDE_MAX) {
    throw fail('bad_input', `${label} must be a positive integer up to ${SIDE_MAX}`);
  }
  return value;
}

function altOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > ALT_MAX) {
    throw fail('bad_input', `alt_text must be text of at most ${ALT_MAX} characters`);
  }
  return value;
}

async function loadAsset(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'assets', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `asset ${id} was not found`);
    throw error;
  }
}

async function listVariants(ctx: PluginContext, assetId: string): Promise<Row[]> {
  const page = await ctx.sdk.data.list({
    table: 'variants',
    where: { asset_id: assetId },
    limit: 20,
  });
  return page.items as Row[];
}

/** The asset as clients see it: the storage path never leaves the plugin. */
export function assetView(row: Row, variants: Row[]): Plain {
  return {
    id: String(row.id),
    content_type: String(row.content_type),
    size: Number(row.size),
    is_private: row.is_private === true,
    alt_text: row.alt_text ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    variant_status: row.variant_status ?? null,
    variants: variants.map((variant) => ({
      name: String(variant.name),
      content_type: String(variant.content_type),
      size: Number(variant.size),
      width: variant.width ?? null,
      height: variant.height ?? null,
    })),
  };
}

export async function listAssets(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request?.query) ?? {};
  const where: Record<string, boolean> = {};
  if (query.is_private !== undefined && query.is_private !== null && query.is_private !== '') {
    if (query.is_private === true || query.is_private === 'true') where.is_private = true;
    else if (query.is_private === false || query.is_private === 'false') where.is_private = false;
    else throw fail('bad_input', 'is_private must be true or false');
  }
  let limit = 50;
  if (query.limit !== undefined && query.limit !== null && query.limit !== '') {
    const raw = typeof query.limit === 'number' ? query.limit : Number(query.limit);
    if (!Number.isInteger(raw) || raw < 1 || raw > 100) throw fail('bad_input', 'limit must be 1 to 100');
    limit = raw;
  }
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'assets',
    ...(Object.keys(where).length > 0 ? { where } : {}),
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
  });
  return {
    status: 200,
    body: {
      items: (page.items as Row[]).map((row) => assetView(row, [])),
      next_cursor: page.next_cursor ?? null,
    },
  };
}

export async function getAsset(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const asset = await loadAsset(ctx, id);
  const variants = await listVariants(ctx, id);
  return { status: 200, body: assetView(asset, variants) };
}

export async function updateAsset(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['alt_text', 'width', 'height'], 'body');
  if (body.alt_text === undefined && body.width === undefined && body.height === undefined) {
    throw fail('bad_input', 'at least one of alt_text, width, height is required');
  }
  const patch: Record<string, Plain> = {};
  if (body.alt_text !== undefined) patch.alt_text = altOf(body.alt_text);
  if (body.width !== undefined) patch.width = sideOf(body.width, 'width');
  if (body.height !== undefined) patch.height = sideOf(body.height, 'height');
  const current = await loadAsset(ctx, id);
  const updated = (await ctx.sdk.data.update({
    table: 'assets',
    id,
    patch,
    expected_version: current.version,
  })) as Row;
  const variants = await listVariants(ctx, id);
  return { status: 200, body: assetView(updated, variants) };
}

export async function deleteAsset(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const asset = await loadAsset(ctx, id);
  const variants = await listVariants(ctx, id);
  await storage(ctx, 'delete', { path: String(asset.storage_path) });
  for (const variant of variants) {
    await storage(ctx, 'delete', { path: String(variant.storage_path) });
  }
  await ctx.sdk.data.batch({
    operations: [
      ...variants.map((variant) => ({ op: 'delete' as const, table: 'variants', id: String(variant.id) })),
      { op: 'delete', table: 'assets', id },
    ],
  });
  await ctx.sdk.audit.record({ action: 'media.asset_deleted', target: id });
  return { status: 200, body: { deleted: true } };
}

export async function putFileMeta(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const fileId = idOf(asRecord(request?.params)?.file_id, 'file_id');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['alt_text', 'width', 'height'], 'body');
  const fields = {
    alt_text: altOf(body.alt_text),
    width: sideOf(body.width, 'width'),
    height: sideOf(body.height, 'height'),
  };
  const written = await ctx.sdk.data.insert_if_absent({
    table: 'file_meta',
    key: ['file_id'],
    row: { file_id: fileId, ...fields },
  });
  if (written.inserted) return { status: 201, body: { file_id: fileId, ...fields } };
  const current = written.row as Row;
  await ctx.sdk.data.update({
    table: 'file_meta',
    id: current.id,
    patch: fields,
    expected_version: current.version,
  });
  return { status: 200, body: { file_id: fileId, ...fields } };
}

export async function getStoreFileMeta(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const fileId = idOf(asRecord(request?.params)?.file_id, 'file_id');
  const listed = await ctx.sdk.data.list({
    table: 'file_meta',
    where: { file_id: fileId },
    limit: 1,
  });
  const row = listed.items[0] as Row | undefined;
  if (row === undefined) throw fail('not_found', `file meta ${fileId} was not found`);
  return {
    status: 200,
    body: {
      file_id: fileId,
      alt_text: row.alt_text ?? null,
      width: row.width ?? null,
      height: row.height ?? null,
    },
  };
}
