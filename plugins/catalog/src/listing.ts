import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, mapDataError, type Row, textOf } from './shared.ts';

type Where = Record<
  string,
  string | number | boolean | null | { gte?: string; lte?: string; gt?: string; lt?: string }
>;

const ALLOWED_QUERY = new Set([
  'category',
  'collection',
  'tag',
  'available',
  'price_min',
  'price_max',
  'currency',
  'sort',
  'limit',
  'cursor',
]);
const OPTION_QUERY = /^option\[([^\]]+)\]$/;
const SORTS = new Set(['newest', 'title', 'price_asc', 'price_desc']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

type ParsedQuery = {
  category?: string;
  collection?: string;
  tag?: string;
  options: Array<{ name: string; value: string }>;
  available?: boolean;
  price_min?: string;
  price_max?: string;
  currency?: string;
  sort: string;
  limit: number;
  cursor?: string;
};

type Driver =
  | { kind: 'link'; table: string; column: string; value: string; productField: 'product_id' }
  | { kind: 'option'; name: string; value: string }
  | { kind: 'price'; currency: string; min?: string; max?: string }
  | { kind: 'products' };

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

function parseQuery(raw: Record<string, Plain>): ParsedQuery {
  const options: Array<{ name: string; value: string }> = [];
  for (const key of Object.keys(raw)) {
    if (ALLOWED_QUERY.has(key)) continue;
    const match = OPTION_QUERY.exec(key);
    if (match) {
      const value = raw[key];
      if (typeof value !== 'string' || value === '') {
        throw fail('bad_input', `${key} must be a non-empty string`);
      }
      options.push({ name: match[1], value });
      continue;
    }
    throw fail('bad_input', `unknown query name ${key}`);
  }

  const limitRaw = typeof raw.limit === 'string' ? Number(raw.limit) : DEFAULT_LIMIT;
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, MAX_LIMIT) : DEFAULT_LIMIT;

  const sort = typeof raw.sort === 'string' && raw.sort !== '' ? raw.sort : 'title';
  if (!SORTS.has(sort)) throw fail('bad_input', 'sort must be newest, title, price_asc or price_desc');

  const currency = typeof raw.currency === 'string' && raw.currency !== '' ? raw.currency : undefined;
  const priceMin = typeof raw.price_min === 'string' && raw.price_min !== '' ? raw.price_min : undefined;
  const priceMax = typeof raw.price_max === 'string' && raw.price_max !== '' ? raw.price_max : undefined;
  if (
    (priceMin !== undefined || priceMax !== undefined || sort === 'price_asc' || sort === 'price_desc') &&
    !currency
  ) {
    throw fail('bad_input', 'currency is required for price filters and price sorts');
  }
  if (priceMin !== undefined && !/^(0|[1-9][0-9]{0,18})$/.test(priceMin)) {
    throw fail('bad_input', 'price_min must be a digit string of minor units');
  }
  if (priceMax !== undefined && !/^(0|[1-9][0-9]{0,18})$/.test(priceMax)) {
    throw fail('bad_input', 'price_max must be a digit string of minor units');
  }

  let available: boolean | undefined;
  if (raw.available !== undefined) {
    if (raw.available === 'true') available = true;
    else if (raw.available === 'false') available = false;
    else throw fail('bad_input', 'available must be true or false');
  }

  return {
    category: typeof raw.category === 'string' && raw.category !== '' ? raw.category : undefined,
    collection: typeof raw.collection === 'string' && raw.collection !== '' ? raw.collection : undefined,
    tag: typeof raw.tag === 'string' && raw.tag !== '' ? raw.tag : undefined,
    options,
    available,
    price_min: priceMin,
    price_max: priceMax,
    currency,
    sort,
    limit,
    cursor: typeof raw.cursor === 'string' && raw.cursor !== '' ? raw.cursor : undefined,
  };
}

function pickDriver(query: ParsedQuery): Driver {
  if (query.category) {
    return {
      kind: 'link',
      table: 'product_categories',
      column: 'category_id',
      value: query.category,
      productField: 'product_id',
    };
  }
  if (query.collection) {
    return {
      kind: 'link',
      table: 'product_collections',
      column: 'collection_id',
      value: query.collection,
      productField: 'product_id',
    };
  }
  if (query.tag) {
    return { kind: 'link', table: 'product_tags', column: 'tag_id', value: query.tag, productField: 'product_id' };
  }
  if (query.options.length > 0) {
    return { kind: 'option', name: query.options[0].name, value: query.options[0].value };
  }
  if (
    query.price_min !== undefined ||
    query.price_max !== undefined ||
    query.sort === 'price_asc' ||
    query.sort === 'price_desc'
  ) {
    return {
      kind: 'price',
      currency: query.currency as string,
      min: query.price_min,
      max: query.price_max,
    };
  }
  return { kind: 'products' };
}

function encodeCursor(payload: { sort: string; key: string; id: string }): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string, sort: string): { key: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      sort?: string;
      key?: string;
      id?: string;
    };
    if (parsed.sort !== sort || typeof parsed.key !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('bad');
    }
    return { key: parsed.key, id: parsed.id };
  } catch {
    throw fail('bad_input', 'cursor is not valid');
  }
}

function sortKey(product: Row, sort: string, priceByProduct: Map<string, Row>): string {
  if (sort === 'newest') return String(product.id);
  if (sort === 'title') return String(product.title ?? '');
  const price = priceByProduct.get(String(product.id));
  return price ? String(price.min_minor) : '0';
}

function compareProducts(a: Row, b: Row, sort: string, priceByProduct: Map<string, Row>): number {
  const keyA = sortKey(a, sort, priceByProduct);
  const keyB = sortKey(b, sort, priceByProduct);
  if (sort === 'price_asc' || sort === 'newest') {
    // newest uses UUIDv7 id desc; price_asc uses numeric money
    if (sort === 'price_asc') {
      const diff = BigInt(keyA) < BigInt(keyB) ? -1 : BigInt(keyA) > BigInt(keyB) ? 1 : 0;
      if (diff !== 0) return diff;
    } else {
      if (keyA !== keyB) return keyA < keyB ? 1 : -1;
    }
  } else if (sort === 'price_desc') {
    const diff = BigInt(keyA) > BigInt(keyB) ? -1 : BigInt(keyA) < BigInt(keyB) ? 1 : 0;
    if (diff !== 0) return diff;
  } else if (keyA !== keyB) {
    return keyA < keyB ? -1 : 1;
  }
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

async function productIdsFromDriver(ctx: PluginContext, driver: Driver): Promise<string[] | null> {
  if (driver.kind === 'products') return null;
  if (driver.kind === 'link') {
    const rows = await listAll(ctx, driver.table, { [driver.column]: driver.value });
    return rows.map((row) => String(row[driver.productField]));
  }
  if (driver.kind === 'option') {
    const rows = await listAll(ctx, 'option_values', { name: driver.name, value: driver.value });
    return rows.map((row) => String(row.product_id));
  }
  const where: Where = { currency: driver.currency };
  if (driver.min !== undefined) where.min_minor = { gte: driver.min };
  if (driver.max !== undefined) where.min_minor = { ...(where.min_minor as object), lte: driver.max };
  const rows = await listAll(ctx, 'product_prices', where);
  return rows.map((row) => String(row.product_id));
}

async function passesSecondaryFilters(
  ctx: PluginContext,
  product: Row,
  query: ParsedQuery,
  driver: Driver,
): Promise<boolean> {
  if (query.available !== undefined && Boolean(product.available) !== query.available) return false;

  if (query.category && !(driver.kind === 'link' && driver.table === 'product_categories')) {
    const links = await listAll(ctx, 'product_categories', {
      product_id: String(product.id),
      category_id: query.category,
    });
    if (links.length === 0) return false;
  }
  if (query.collection && !(driver.kind === 'link' && driver.table === 'product_collections')) {
    const links = await listAll(ctx, 'product_collections', {
      product_id: String(product.id),
      collection_id: query.collection,
    });
    if (links.length === 0) return false;
  }
  if (query.tag && !(driver.kind === 'link' && driver.table === 'product_tags')) {
    const links = await listAll(ctx, 'product_tags', {
      product_id: String(product.id),
      tag_id: query.tag,
    });
    if (links.length === 0) return false;
  }

  for (const option of query.options) {
    if (driver.kind === 'option' && driver.name === option.name && driver.value === option.value) continue;
    const rows = await listAll(ctx, 'option_values', {
      product_id: String(product.id),
      name: option.name,
      value: option.value,
    });
    if (rows.length === 0) return false;
  }

  if (query.currency && (query.price_min !== undefined || query.price_max !== undefined) && driver.kind !== 'price') {
    const prices = await listAll(ctx, 'product_prices', { product_id: String(product.id), currency: query.currency });
    if (prices.length === 0) return false;
    const min = BigInt(String(prices[0].min_minor));
    if (query.price_min !== undefined && min < BigInt(query.price_min)) return false;
    if (query.price_max !== undefined && min > BigInt(query.price_max)) return false;
  }

  return true;
}

export type ListProductsOptions = {
  /** When set, only rows with this status are listed (storefront published filter). */
  status?: string;
};

export async function listProducts(
  request: Record<string, Plain>,
  ctx: PluginContext,
  options: ListProductsOptions = {},
): Promise<Plain> {
  const query = parseQuery(asRecord(request?.query) ?? {});
  const driver = pickDriver(query);

  const candidateIds = await productIdsFromDriver(ctx, driver);
  let products: Row[];
  if (candidateIds === null) {
    const where: Where = {};
    if (options.status !== undefined) where.status = options.status;
    if (query.available !== undefined) where.available = query.available;
    products = await listAll(ctx, 'products', where);
  } else {
    const unique = [...new Set(candidateIds)];
    products = [];
    for (const id of unique) {
      try {
        products.push((await ctx.sdk.data.get({ table: 'products', id })) as Row);
      } catch (error) {
        if ((error as { code?: string })?.code === 'not_found') continue;
        throw error;
      }
    }
  }

  const filtered: Row[] = [];
  for (const product of products) {
    if (options.status !== undefined && String(product.status) !== options.status) continue;
    if (await passesSecondaryFilters(ctx, product, query, driver)) filtered.push(product);
  }

  const priceByProduct = new Map<string, Row>();
  if (
    query.currency &&
    (query.sort === 'price_asc' || query.sort === 'price_desc' || query.price_min || query.price_max)
  ) {
    for (const product of filtered) {
      const rows = await listAll(ctx, 'product_prices', {
        product_id: String(product.id),
        currency: query.currency,
      });
      if (rows[0]) priceByProduct.set(String(product.id), rows[0]);
    }
    if (query.sort === 'price_asc' || query.sort === 'price_desc') {
      // Price sorts only include products that have a denormalized price row.
      for (let i = filtered.length - 1; i >= 0; i -= 1) {
        if (!priceByProduct.has(String(filtered[i].id))) filtered.splice(i, 1);
      }
    }
  }

  filtered.sort((a, b) => compareProducts(a, b, query.sort, priceByProduct));

  let start = 0;
  if (query.cursor) {
    const at = decodeCursor(query.cursor, query.sort);
    start = filtered.findIndex((row) => {
      const key = sortKey(row, query.sort, priceByProduct);
      if (query.sort === 'price_asc') {
        const cmp = BigInt(key) < BigInt(at.key) ? -1 : BigInt(key) > BigInt(at.key) ? 1 : 0;
        if (cmp !== 0) return cmp > 0;
      } else if (query.sort === 'price_desc') {
        const cmp = BigInt(key) > BigInt(at.key) ? -1 : BigInt(key) < BigInt(at.key) ? 1 : 0;
        if (cmp !== 0) return cmp > 0;
      } else if (query.sort === 'newest') {
        if (key !== at.key) return key < at.key;
      } else if (key !== at.key) {
        return key > at.key;
      }
      return String(row.id) > at.id;
    });
    if (start < 0) start = filtered.length;
  }

  const page = filtered.slice(start, start + query.limit);
  const last = page[page.length - 1];
  const next_cursor =
    start + query.limit < filtered.length && last
      ? encodeCursor({ sort: query.sort, key: sortKey(last, query.sort, priceByProduct), id: String(last.id) })
      : null;

  return { status: 200, body: { items: page as Plain[], next_cursor } };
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
  if (Boolean(product.available) === body.available) return { ok: true };
  await ctx.sdk.data.update({
    table: 'products',
    id: String(product.id),
    patch: { available: body.available },
    expected_version: product.version,
  });
  return { ok: true };
}
