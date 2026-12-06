import type { Plain, PluginContext } from '#sdk';
import { announceChanged, asRecord, fail, handleOf, mapDataError, type Row, textOf } from './shared.ts';

const KIND_EVENT: Record<string, string> = {
  categories: 'category',
  collections: 'collection',
  tags: 'tag',
};

type LinkKind = 'category' | 'collection' | 'tag';

const LINK_TABLE: Record<LinkKind, { table: string; column: string }> = {
  category: { table: 'product_categories', column: 'category_id' },
  collection: { table: 'product_collections', column: 'collection_id' },
  tag: { table: 'product_tags', column: 'tag_id' },
};

const ENTITY_TABLE: Record<string, { table: string; link?: LinkKind }> = {
  categories: { table: 'categories', link: 'category' },
  collections: { table: 'collections', link: 'collection' },
  tags: { table: 'tags', link: 'tag' },
  'product-types': { table: 'product_types' },
};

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

async function ensureExists(ctx: PluginContext, table: string, id: string, label: string) {
  try {
    await ctx.sdk.data.get({ table, id });
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') {
      throw fail('not_found', `${label} ${id} was not found`);
    }
    throw error;
  }
}

function entityBody(kind: string, body: Record<string, Plain>) {
  const name = textOf(body.name, 'name');
  const handle = handleOf(body.handle);
  const row: Record<string, Plain> = { name, handle };
  if (kind === 'categories') {
    if (body.parent_id === undefined || body.parent_id === null) {
      row.parent_id = null;
    } else {
      row.parent_id = textOf(body.parent_id, 'parent_id');
    }
  }
  return row;
}

export async function createEntity(kind: string, request: Record<string, Plain>, ctx: PluginContext) {
  const meta = ENTITY_TABLE[kind];
  if (!meta) throw fail('bad_input', `unknown entity ${kind}`);
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  const row = entityBody(kind, body);
  if (kind === 'categories' && typeof row.parent_id === 'string') {
    await ensureExists(ctx, 'categories', row.parent_id, 'category');
  }
  try {
    const created = (await ctx.sdk.data.insert({ table: meta.table, row })) as Row;
    const eventKind = KIND_EVENT[kind];
    if (eventKind !== undefined) await announceChanged(ctx, eventKind, String(created.id));
    return { status: 201, body: created };
  } catch (error) {
    mapDataError(error);
  }
}

export async function getEntity(kind: string, request: Record<string, Plain>, ctx: PluginContext) {
  const meta = ENTITY_TABLE[kind];
  if (!meta) throw fail('bad_input', `unknown entity ${kind}`);
  const params = asRecord(request?.params) ?? {};
  const id = textOf(params.id, 'id');
  try {
    const row = (await ctx.sdk.data.get({ table: meta.table, id })) as Row;
    return { status: 200, body: row };
  } catch (error) {
    mapDataError(error);
  }
}

export async function listEntities(kind: string, request: Record<string, Plain>, ctx: PluginContext) {
  const meta = ENTITY_TABLE[kind];
  if (!meta) throw fail('bad_input', `unknown entity ${kind}`);
  const query = asRecord(request?.query) ?? {};
  const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : 50;
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 50;
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: meta.table,
    limit,
    ...(cursor ? { cursor } : {}),
    order_by: { column: 'handle', direction: 'asc' },
  });
  return { status: 200, body: { items: page.items as Plain[], next_cursor: page.next_cursor } };
}

export async function deleteEntity(kind: string, request: Record<string, Plain>, ctx: PluginContext) {
  const meta = ENTITY_TABLE[kind];
  if (!meta) throw fail('bad_input', `unknown entity ${kind}`);
  const params = asRecord(request?.params) ?? {};
  const id = textOf(params.id, 'id');
  await ensureExists(ctx, meta.table, id, kind);

  const operations: Array<{ op: 'delete'; table: string; id: string }> = [];
  if (meta.link) {
    const link = LINK_TABLE[meta.link];
    const links = await listAll(ctx, link.table, { [link.column]: id });
    for (const row of links) {
      operations.push({ op: 'delete', table: link.table, id: String(row.id) });
    }
  }
  operations.push({ op: 'delete', table: meta.table, id });
  try {
    await ctx.sdk.data.batch({ operations });
  } catch (error) {
    mapDataError(error);
  }
  const eventKind = KIND_EVENT[kind];
  if (eventKind !== undefined) await announceChanged(ctx, eventKind, id);
  return { status: 200, body: { deleted: true } };
}

export async function setProductLinks(request: Record<string, Plain>, ctx: PluginContext) {
  const params = asRecord(request?.params) ?? {};
  const productId = textOf(params.id, 'id');
  await ensureExists(ctx, 'products', productId, 'product');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');

  const categoryIds = idList(body.category_ids, 'category_ids');
  const collectionIds = idList(body.collection_ids, 'collection_ids');
  const tagIds = idList(body.tag_ids, 'tag_ids');

  for (const id of categoryIds) await ensureExists(ctx, 'categories', id, 'category');
  for (const id of collectionIds) await ensureExists(ctx, 'collections', id, 'collection');
  for (const id of tagIds) await ensureExists(ctx, 'tags', id, 'tag');

  const operations: Array<
    { op: 'delete'; table: string; id: string } | { op: 'insert'; table: string; row: Record<string, Plain> }
  > = [];

  for (const kind of ['category', 'collection', 'tag'] as const) {
    const link = LINK_TABLE[kind];
    const existing = await listAll(ctx, link.table, { product_id: productId });
    for (const row of existing) {
      operations.push({ op: 'delete', table: link.table, id: String(row.id) });
    }
  }

  for (const id of categoryIds) {
    operations.push({
      op: 'insert',
      table: 'product_categories',
      row: { product_id: productId, category_id: id },
    });
  }
  for (const id of collectionIds) {
    operations.push({
      op: 'insert',
      table: 'product_collections',
      row: { product_id: productId, collection_id: id },
    });
  }
  for (const id of tagIds) {
    operations.push({
      op: 'insert',
      table: 'product_tags',
      row: { product_id: productId, tag_id: id },
    });
  }

  if (operations.length > 0) {
    try {
      await ctx.sdk.data.batch({ operations });
    } catch (error) {
      mapDataError(error);
    }
  }
  await announceChanged(ctx, 'product_link', productId);

  return {
    status: 200,
    body: await productLinks(ctx, productId),
  };
}

export async function replaceOptionValues(request: Record<string, Plain>, ctx: PluginContext) {
  const params = asRecord(request?.params) ?? {};
  const productId = textOf(params.id, 'id');
  await ensureExists(ctx, 'products', productId, 'product');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  if (!Array.isArray(body.values)) throw fail('bad_input', 'values must be an array');

  const values = body.values.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `values[${index}] must be an object`);
    return {
      name: textOf(row.name, `values[${index}].name`),
      value: textOf(row.value, `values[${index}].value`),
    };
  });

  const existing = await listAll(ctx, 'option_values', { product_id: productId });
  const operations: Array<
    { op: 'delete'; table: string; id: string } | { op: 'insert'; table: string; row: Record<string, Plain> }
  > = existing.map((row) => ({ op: 'delete' as const, table: 'option_values', id: String(row.id) }));
  for (const value of values) {
    operations.push({
      op: 'insert',
      table: 'option_values',
      row: { product_id: productId, name: value.name, value: value.value },
    });
  }
  if (operations.length > 0) {
    try {
      await ctx.sdk.data.batch({ operations });
    } catch (error) {
      mapDataError(error);
    }
  }
  const written = await listAll(ctx, 'option_values', { product_id: productId });
  return {
    status: 200,
    body: {
      values: written.map((row) => ({
        id: row.id,
        name: String(row.name),
        value: String(row.value),
      })),
    },
  };
}

export async function productLinks(ctx: PluginContext, productId: string) {
  const [categories, collections, tags] = await Promise.all([
    listAll(ctx, 'product_categories', { product_id: productId }),
    listAll(ctx, 'product_collections', { product_id: productId }),
    listAll(ctx, 'product_tags', { product_id: productId }),
  ]);
  return {
    category_ids: categories.map((row) => String(row.category_id)),
    collection_ids: collections.map((row) => String(row.collection_id)),
    tag_ids: tags.map((row) => String(row.tag_id)),
  };
}

function idList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail('bad_input', `${label} must be an array of ids`);
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw fail('bad_input', `${label}[${index}] must be a non-empty string`);
    }
    return item.trim();
  });
}
