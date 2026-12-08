import type { Plain, PluginContext } from '#sdk';
import { asRecord, CHUNK_BYTES, fail, idOf, MOUNT, numberSetting, type Row, storage } from './common.ts';
import { linkIsValid, MAX_LINK_SECONDS, signLink } from './signing.ts';

async function loadAsset(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'assets', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `asset ${id} was not found`);
    throw error;
  }
}

function intOf(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const raw = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isInteger(raw) || raw < min || raw > max) {
    throw fail('bad_input', `value must be an integer from ${min} to ${max}`);
  }
  return raw;
}

async function pickSource(
  ctx: PluginContext,
  asset: Row,
  variant: unknown,
): Promise<{ storage_path: string; content_type: string }> {
  if (variant === undefined || variant === null || variant === '') {
    return { storage_path: String(asset.storage_path), content_type: String(asset.content_type) };
  }
  if (typeof variant !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(variant)) {
    throw fail('bad_input', 'variant is not valid');
  }
  const listed = await ctx.sdk.data.list({
    table: 'variants',
    where: { asset_id: String(asset.id), name: variant },
    limit: 1,
  });
  const row = listed.items[0] as Row | undefined;
  if (row === undefined) throw fail('not_found', `variant ${variant} was not found`);
  return { storage_path: String(row.storage_path), content_type: String(row.content_type) };
}

export async function signedUrl(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const asset = await loadAsset(ctx, id);
  const base = `${MOUNT}/content/${id}`;
  if (asset.is_private !== true) {
    return { status: 200, body: { url: base, expires_at: null } };
  }
  const query = asRecord(request?.query) ?? {};
  const defaultTtl = await numberSetting(ctx, 'signed_url_ttl_seconds', 3600, 1, MAX_LINK_SECONDS);
  const ttl = intOf(query.ttl_seconds, defaultTtl, 1, MAX_LINK_SECONDS);
  const expires = Math.floor(Date.now() / 1000) + ttl;
  const sig = await signLink(ctx, id, expires);
  const url = `${base}?expires=${expires}&sig=${sig}`;
  return {
    status: 200,
    body: { url, expires, sig, expires_at: new Date(expires * 1000).toISOString() },
  };
}

export async function serveContent(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idOf(asRecord(request?.params)?.id, 'id');
  const query = asRecord(request?.query) ?? {};
  const nowSeconds = Math.floor(Date.now() / 1000);
  const hasSigAttempt = query.expires !== undefined || query.sig !== undefined;
  // Check a provided signature before loading so an unknown id and a bad signature both answer 403.
  let sigOk = false;
  if (hasSigAttempt) {
    sigOk = await linkIsValid(ctx, id, query.expires, query.sig, nowSeconds);
    if (!sigOk) throw fail('forbidden', 'You may not do this.');
  }
  const asset = await loadAsset(ctx, id);
  const isPrivate = asset.is_private === true;
  if (isPrivate && !sigOk) {
    throw fail('forbidden', 'You may not do this.');
  }
  const source = await pickSource(ctx, asset, query.variant);
  const offset = intOf(query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const length = intOf(query.length, CHUNK_BYTES, 1, CHUNK_BYTES);
  const chunk = (await storage(ctx, 'readChunk', {
    path: source.storage_path,
    offset,
    length,
  })) as {
    content_base64: string;
    size: number;
    etag: string;
  };
  const read = Buffer.from(chunk.content_base64, 'base64').length;
  const end = offset + read;
  return {
    status: 200,
    headers: { 'cache-control': isPrivate ? 'private, no-store' : 'public, max-age=300' },
    body: {
      content_base64: chunk.content_base64,
      content_type: source.content_type,
      size: chunk.size,
      etag: chunk.etag,
      offset,
      next_offset: end < chunk.size ? end : null,
    },
  };
}
