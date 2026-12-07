import type { Plain, PluginContext } from '#sdk';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

function idList(value: unknown, label: string, max: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || v === '')) {
    throw fail('bad_input', `${label} must be an array of at most ${max} non-empty strings`);
  }
  return value as string[];
}

/** The input product ids directly linked to any listed category or collection; child categories do not roll up. */
export async function matchProducts(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const productIds = idList(input.product_ids, 'product_ids', 100);
  const categories = new Set(idList(input.category_ids, 'category_ids', 50));
  const collections = new Set(idList(input.collection_ids, 'collection_ids', 50));
  const matched: string[] = [];
  for (const productId of productIds) {
    const [inCategory, inCollection] = await Promise.all([
      categories.size === 0
        ? []
        : ctx.sdk.data
            .list({ table: 'product_categories', where: { product_id: productId }, limit: 200 })
            .then((page) => page.items),
      collections.size === 0
        ? []
        : ctx.sdk.data
            .list({ table: 'product_collections', where: { product_id: productId }, limit: 200 })
            .then((page) => page.items),
    ]);
    if (
      inCategory.some((row) => categories.has(String(row.category_id))) ||
      inCollection.some((row) => collections.has(String(row.collection_id)))
    ) {
      matched.push(productId);
    }
  }
  return { product_ids: matched };
}
