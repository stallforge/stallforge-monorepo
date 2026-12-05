import type { Plain, PluginContext } from '#sdk';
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

/** Thin list — Task 2 replaces this with the filter and sort planner. */
export async function listProducts(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request?.query) ?? {};
  const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : 50;
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 200 ? limitRaw : 50;
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'products',
    limit,
    ...(cursor ? { cursor } : {}),
    order_by: { column: 'title', direction: 'asc' },
  });
  return { status: 200, body: { items: page.items as Plain[], next_cursor: page.next_cursor } };
}

export async function onPriceChanged(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input) ?? {};
  const variantId = textOf(body.variant_id, 'variant_id');
  const currency = textOf(body.currency, 'currency');

  let variant: Row;
  try {
    variant = (await ctx.sdk.data.get({ table: 'variants', id: variantId })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  const productId = String(variant.product_id);
  const variants = await listAll(ctx, 'variants', { product_id: productId });
  const lines = variants.map((row) => ({ variant_id: String(row.id), quantity: 1 }));

  let priced: Array<{ variant_id: string; unit_price: string }>;
  try {
    const answer = (await ctx.sdk.plugins.call({
      plugin: 'pricing',
      service: 'price_lines',
      input: { currency, lines },
    })) as { lines?: Array<{ variant_id: string; unit_price: string }> };
    priced = Array.isArray(answer?.lines) ? answer.lines : [];
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') {
      priced = [];
    } else {
      throw error;
    }
  }

  const amounts = priced.map((line) => BigInt(line.unit_price));
  const existing = await listAll(ctx, 'product_prices', { product_id: productId, currency });

  if (amounts.length === 0) {
    if (existing.length > 0) {
      await ctx.sdk.data.batch({
        operations: existing.map((row) => ({ op: 'delete' as const, table: 'product_prices', id: String(row.id) })),
      });
    }
    return { ok: true };
  }

  let min = amounts[0];
  let max = amounts[0];
  for (const amount of amounts) {
    if (amount < min) min = amount;
    if (amount > max) max = amount;
  }

  if (existing.length === 0) {
    await ctx.sdk.data.insert({
      table: 'product_prices',
      row: {
        product_id: productId,
        currency,
        min_minor: String(min),
        max_minor: String(max),
      },
    });
  } else {
    await ctx.sdk.data.update({
      table: 'product_prices',
      id: String(existing[0].id),
      patch: { min_minor: String(min), max_minor: String(max) },
      expected_version: existing[0].version,
    });
  }
  return { ok: true };
}

export async function onStockChanged(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input) ?? {};
  const variantId = textOf(body.variant_id, 'variant_id');
  if (typeof body.available !== 'boolean') throw fail('bad_input', 'available must be a boolean');

  let variant: Row;
  try {
    variant = (await ctx.sdk.data.get({ table: 'variants', id: variantId })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  const product = (await ctx.sdk.data.get({ table: 'products', id: String(variant.product_id) })) as Row;
  await ctx.sdk.data.update({
    table: 'products',
    id: String(product.id),
    patch: { available: body.available },
    expected_version: product.version,
  });
  return { ok: true };
}
