import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function intOf(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  return fallback;
}

function moneyOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) {
    throw fail('bad_input', 'price_min_minor must be a digit string of minor units');
  }
  return value;
}

type VariantInput = {
  sku: string;
  requires_shipping: boolean;
  tax_class: string;
  weight_grams: number;
};

function parseVariants(raw: unknown): VariantInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw fail('bad_input', 'variants must be a non-empty array');
  return raw.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `variants[${index}] must be an object`);
    return {
      sku: textOf(row.sku, `variants[${index}].sku`),
      requires_shipping: boolOf(row.requires_shipping, true),
      tax_class: typeof row.tax_class === 'string' && row.tax_class !== '' ? row.tax_class : 'standard',
      weight_grams: intOf(row.weight_grams, 0),
    };
  });
}

async function productWithVariants(ctx: PluginContext, product: Row) {
  const variants = await ctx.sdk.data.list({
    table: 'variants',
    where: { product_id: String(product.id) },
    limit: 200,
  });
  return { ...product, variants: variants.items };
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async createProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const title = textOf(body.title, 'title');
    const handle = textOf(body.handle, 'handle');
    const defaultStatus = await ctx.sdk.settings.get('default_status');
    const status =
      typeof body.status === 'string' && body.status !== ''
        ? body.status
        : typeof defaultStatus === 'string' && defaultStatus !== ''
          ? defaultStatus
          : 'draft';
    const priceMin = moneyOf(body.price_min_minor);
    const available = boolOf(body.available, true);
    const variants = parseVariants(body.variants);

    // Host-assigned product ids are only known after insert, so the product row is written first and
    // every variant is written in one batch keyed by that id.
    const product = (await ctx.sdk.data.insert({
      table: 'products',
      row: {
        title,
        handle,
        status,
        price_min_minor: priceMin,
        available,
      },
    })) as Row;
    try {
      const written = await ctx.sdk.data.batch({
        operations: variants.map((variant) => ({
          op: 'insert' as const,
          table: 'variants',
          row: {
            product_id: String(product.id),
            sku: variant.sku,
            requires_shipping: variant.requires_shipping,
            tax_class: variant.tax_class,
            weight_grams: variant.weight_grams,
          },
        })),
      });
      return {
        status: 201,
        body: { ...product, variants: written.results as Plain[] },
      };
    } catch (error) {
      await ctx.sdk.data.delete({ table: 'products', id: String(product.id) }).catch(() => undefined);
      throw error;
    }
  },

  async listProducts(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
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
  },

  async getProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    const product = (await ctx.sdk.data.get({ table: 'products', id })) as Row;
    const full = await productWithVariants(ctx, product);
    return { status: 200, body: { ...full, variants: full.variants as Plain[] } };
  },

  async getVariants(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (ids.length === 0) return { items: [] };
    const items: Plain[] = [];
    for (const id of ids) {
      let variant: Row;
      try {
        variant = (await ctx.sdk.data.get({ table: 'variants', id })) as Row;
      } catch (error) {
        if ((error as { code?: string })?.code === 'not_found') continue;
        throw error;
      }
      let title = '';
      try {
        const product = (await ctx.sdk.data.get({ table: 'products', id: String(variant.product_id) })) as Row;
        title = String(product.title ?? '');
      } catch {
        title = '';
      }
      items.push({ ...variant, product_title: title });
    }
    return { items };
  },
};
