import type { Plain, PluginContext } from '#sdk';
import { currencyOf } from './prices.ts';
import { announceChanged, asRecord, fail, handleOf, mapDataError, type Row, textOf } from './shared.ts';
import { storeProductView } from './store.ts';

export type HandleKind = 'product' | 'collection';

// The loader mounts a plugin route at /plugins/<name><path> (loader/routes.mjs, httpPath).
const MOUNT = '/plugins/catalog';
const BY_HANDLE: Record<HandleKind, string> = {
  product: '/store/products/by-handle/',
  collection: '/store/collections/by-handle/',
};

type Operation =
  | { op: 'delete'; table: string; id: string }
  | { op: 'insert'; table: string; row: Record<string, Plain> };

export async function redirectFor(ctx: PluginContext, kind: HandleKind, handle: string): Promise<Row | null> {
  const found = await ctx.sdk.data.list({
    table: 'handle_redirects',
    where: { kind, old_handle: handle },
    limit: 1,
  });
  return (found.items[0] as Row | undefined) ?? null;
}

/**
 * Operations that record one handle change. Run them in the same data.batch as the entity update.
 * They replace an older redirect for the same old handle and drop any redirect for the new handle,
 * because a live handle always wins over a redirect.
 */
export async function renameOperations(
  ctx: PluginContext,
  kind: HandleKind,
  entityId: string,
  oldHandle: string,
  newHandle: string,
): Promise<Operation[]> {
  if (oldHandle === newHandle) return [];
  const operations: Operation[] = [];
  const stale = await redirectFor(ctx, kind, oldHandle);
  if (stale !== null) operations.push({ op: 'delete', table: 'handle_redirects', id: String(stale.id) });
  operations.push({
    op: 'insert',
    table: 'handle_redirects',
    row: { kind, old_handle: oldHandle, entity_id: entityId },
  });
  const taken = await redirectFor(ctx, kind, newHandle);
  if (taken !== null) operations.push({ op: 'delete', table: 'handle_redirects', id: String(taken.id) });
  return operations;
}

export function redirectAnswer(kind: HandleKind, from: string, target: { id: string; handle: string }): Plain {
  return {
    status: 301,
    headers: { location: `${MOUNT}${BY_HANDLE[kind]}${encodeURIComponent(target.handle)}` },
    body: { redirect: { kind, from, handle: target.handle, id: target.id } },
  };
}

export async function liveByHandle(ctx: PluginContext, table: string, handle: string): Promise<Row | null> {
  const found = await ctx.sdk.data.list({ table, where: { handle }, limit: 1 });
  return (found.items[0] as Row | undefined) ?? null;
}

async function publishedById(ctx: PluginContext, id: string): Promise<Row | null> {
  try {
    const row = (await ctx.sdk.data.get({ table: 'products', id })) as Row;
    return String(row.status) === 'published' ? row : null;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') return null;
    throw error;
  }
}

export async function getStoreProductByHandle(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const handle = handleOf(params.handle);
  const live = await liveByHandle(ctx, 'products', handle);
  if (live !== null) {
    if (String(live.status) !== 'published') throw fail('not_found', 'product was not found');
    const options = { currency: currencyOf(asRecord(request?.query)), withVariantPrices: true };
    return { status: 200, body: await storeProductView(ctx, live, undefined, options) };
  }
  const moved = await redirectFor(ctx, 'product', handle);
  if (moved === null) throw fail('not_found', 'product was not found');
  const target = await publishedById(ctx, String(moved.entity_id));
  if (target === null) throw fail('not_found', 'product was not found');
  return redirectAnswer('product', handle, { id: String(target.id), handle: String(target.handle) });
}

export async function listHandleRedirects(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request?.query) ?? {};
  const kind = typeof query.kind === 'string' && query.kind !== '' ? query.kind : undefined;
  if (kind !== undefined && kind !== 'product' && kind !== 'collection') {
    throw fail('bad_input', 'kind must be product or collection');
  }
  const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : 50;
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 50;
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'handle_redirects',
    ...(kind !== undefined ? { where: { kind } } : {}),
    limit,
    ...(cursor ? { cursor } : {}),
  });
  return { status: 200, body: { items: page.items as Plain[], next_cursor: page.next_cursor } };
}

export async function deleteHandleRedirect(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const id = String(params.id ?? '');
  if (id === '') throw fail('bad_input', 'id is required');
  await ctx.sdk.data.delete({ table: 'handle_redirects', id });
  return { status: 200, body: { deleted: true } };
}

export async function updateCollection(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const id = String(params.id ?? '');
  if (id === '') throw fail('bad_input', 'id is required');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  const patch: Record<string, Plain> = {};
  if (body.name !== undefined) patch.name = textOf(body.name, 'name');
  if (body.handle !== undefined) patch.handle = handleOf(body.handle);
  if (Object.keys(patch).length === 0) throw fail('bad_input', 'send name, handle or both');
  let current: Row;
  try {
    current = (await ctx.sdk.data.get({ table: 'collections', id })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  const renamed = patch.handle !== undefined && patch.handle !== current.handle;
  try {
    let updated: Row;
    if (renamed) {
      const written = await ctx.sdk.data.batch({
        operations: [
          { op: 'update', table: 'collections', id, patch, expected_version: current.version },
          ...(await renameOperations(ctx, 'collection', id, String(current.handle), String(patch.handle))),
        ],
      });
      updated = written.results[0] as Row;
    } else {
      updated = (await ctx.sdk.data.update({
        table: 'collections',
        id,
        patch,
        expected_version: current.version,
      })) as Row;
    }
    await announceChanged(ctx, 'collection', id);
    return { status: 200, body: updated };
  } catch (error) {
    mapDataError(error);
  }
}

export async function getStoreCollectionByHandle(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const handle = handleOf(params.handle);
  const live = await liveByHandle(ctx, 'collections', handle);
  if (live !== null) {
    return { status: 200, body: { id: String(live.id), name: String(live.name ?? ''), handle: String(live.handle) } };
  }
  const moved = await redirectFor(ctx, 'collection', handle);
  if (moved === null) throw fail('not_found', 'collection was not found');
  try {
    const target = (await ctx.sdk.data.get({ table: 'collections', id: String(moved.entity_id) })) as Row;
    return redirectAnswer('collection', handle, { id: String(target.id), handle: String(target.handle) });
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', 'collection was not found');
    throw error;
  }
}
