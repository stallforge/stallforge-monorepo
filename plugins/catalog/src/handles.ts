import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, handleOf, type Row } from './shared.ts';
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
    return { status: 200, body: await storeProductView(ctx, live) };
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
