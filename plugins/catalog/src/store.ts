import type { Plain, PluginContext } from '#sdk';
import { listProducts } from './listing.ts';
import { asRecord, fail, mapDataError, type Row, textOf } from './shared.ts';

type Where = Record<string, string | number | boolean | null>;

async function listAll(ctx: PluginContext, table: string, where: Where): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await ctx.sdk.data.list({
      table,
      where,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...(page.items as Row[]));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return items;
}

/** Public product shape: only the fields the storefront allow-list names. */
export async function storeProductView(ctx: PluginContext, product: Row): Promise<Plain> {
  const variants = await ctx.sdk.data.list({
    table: 'variants',
    where: { product_id: String(product.id) },
    limit: 200,
  });
  const optionRows = await listAll(ctx, 'option_values', { product_id: String(product.id) });
  const optionsByName = new Map<string, string[]>();
  for (const row of optionRows) {
    const name = String(row.name);
    const value = String(row.value);
    const bucket = optionsByName.get(name) ?? [];
    if (!bucket.includes(value)) bucket.push(value);
    optionsByName.set(name, bucket);
  }
  const tagLinks = await listAll(ctx, 'product_tags', { product_id: String(product.id) });
  const tags: Plain[] = [];
  for (const link of tagLinks) {
    try {
      const tag = (await ctx.sdk.data.get({ table: 'tags', id: String(link.tag_id) })) as Row;
      tags.push({ id: String(tag.id), handle: String(tag.handle), name: String(tag.name) });
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') continue;
      throw error;
    }
  }

  return {
    id: String(product.id),
    title: String(product.title ?? ''),
    handle: String(product.handle ?? ''),
    description: product.description ?? null,
    images: product.images ?? null,
    tags,
    options: [...optionsByName.entries()].map(([name, values]) => ({ name, values })),
    variants: (variants.items as Row[]).map((variant) => ({
      id: String(variant.id),
      sku: String(variant.sku ?? ''),
      options: (variant.options as Plain) ?? null,
      requires_shipping: variant.requires_shipping !== false,
    })),
  };
}

export async function listStoreProducts(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const listed = asRecord(await listProducts(request, ctx, { status: 'published' })) ?? {};
  const body = asRecord(listed.body) ?? {};
  const rawItems = Array.isArray(body.items) ? (body.items as Row[]) : [];
  const items: Plain[] = [];
  for (const product of rawItems) {
    items.push(await storeProductView(ctx, product));
  }
  return {
    status: 200,
    body: {
      items,
      next_cursor: body.next_cursor ?? null,
    },
  };
}

export async function getStoreProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const id = textOf(params.id, 'id');
  try {
    const product = (await ctx.sdk.data.get({ table: 'products', id })) as Row;
    if (String(product.status) !== 'published') {
      throw fail('not_found', `product ${id} was not found`);
    }
    return { status: 200, body: await storeProductView(ctx, product) };
  } catch (error) {
    mapDataError(error);
  }
}

function entityView(row: Row, withParent: boolean): Plain {
  const out: Plain = {
    id: String(row.id),
    name: String(row.name ?? ''),
    handle: String(row.handle ?? ''),
  };
  if (withParent) out.parent_id = row.parent_id === undefined || row.parent_id === null ? null : String(row.parent_id);
  return out;
}

export async function listStoreCategories(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const items = (await listAll(ctx, 'categories', {})).map((row) => entityView(row, true));
  return { status: 200, body: { items } };
}

export async function listStoreCollections(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const items = (await listAll(ctx, 'collections', {})).map((row) => entityView(row, false));
  return { status: 200, body: { items } };
}
