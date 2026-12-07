import type { Plain, PluginContext, PluginModule } from '#sdk';
import {
  createEntity,
  deleteEntity,
  getEntity,
  listEntities,
  productLinks,
  replaceOptionValues,
  setProductLinks,
} from './entities.ts';
import {
  deleteHandleRedirect,
  getStoreCollectionByHandle,
  getStoreProductByHandle,
  listHandleRedirects,
  renameOperations,
  updateCollection,
} from './handles.ts';
import { listProducts, onPriceChanged, onStockChanged } from './listing.ts';
import { matchProducts } from './membership.ts';
import { searchStoreProducts } from './search.ts';
import {
  announceChanged,
  asRecord,
  boolOf,
  descriptionOf,
  fail,
  handleOf,
  imagesOf,
  mapDataError,
  moneyOf,
  type Row,
  requiredBool,
  statusOf,
  textOf,
} from './shared.ts';
import { getStoreProduct, listStoreCategories, listStoreCollections, listStoreProducts } from './store.ts';
import { updateVariant, variantFields, volumetricDivisor } from './variants.ts';

function parseVariants(raw: unknown, divisor: number) {
  if (!Array.isArray(raw) || raw.length === 0) throw fail('bad_input', 'variants must be a non-empty array');
  return raw.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `variants[${index}] must be an object`);
    return variantFields(row, `variants[${index}]`, divisor);
  });
}

async function productWithVariants(ctx: PluginContext, product: Row) {
  const variants = await ctx.sdk.data.list({
    table: 'variants',
    where: { product_id: String(product.id) },
    limit: 200,
  });
  const links = await productLinks(ctx, String(product.id));
  return { ...product, variants: variants.items, ...links };
}

async function defaultStatus(ctx: PluginContext): Promise<string> {
  const setting = await ctx.sdk.settings.get('default_status');
  return typeof setting === 'string' && setting !== '' ? setting : 'draft';
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('price.changed', 'onPriceChanged');
    await ctx.sdk.events.on('stock.changed', 'onStockChanged');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async createProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const title = textOf(body.title, 'title');
    const handle = handleOf(body.handle);
    const status = statusOf(body.status, await defaultStatus(ctx));
    const description = descriptionOf(body.description);
    const images = imagesOf(body.images);
    const productTypeId =
      body.product_type_id === undefined || body.product_type_id === null
        ? null
        : textOf(body.product_type_id, 'product_type_id');
    if (productTypeId !== null) {
      try {
        await ctx.sdk.data.get({ table: 'product_types', id: productTypeId });
      } catch (error) {
        mapDataError(error);
      }
    }
    const priceMin = moneyOf(body.price_min_minor, 'price_min_minor');
    const available = boolOf(body.available, true);
    const divisor = await volumetricDivisor(ctx);
    const variants = parseVariants(body.variants, divisor);

    let product: Row;
    try {
      product = (await ctx.sdk.data.insert({
        table: 'products',
        row: {
          title,
          handle,
          status,
          description,
          images,
          product_type_id: productTypeId,
          price_min_minor: priceMin,
          available,
        },
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }

    try {
      const written = await ctx.sdk.data.batch({
        operations: variants.map((variant) => ({
          op: 'insert' as const,
          table: 'variants',
          row: {
            product_id: String(product.id),
            sku: variant.sku,
            options: variant.options,
            requires_shipping: variant.requires_shipping,
            tax_class: variant.tax_class,
            weight_grams: variant.weight_grams,
            length_mm: variant.length_mm,
            width_mm: variant.width_mm,
            height_mm: variant.height_mm,
            origin_country: variant.origin_country,
            customs_code: variant.customs_code,
            volumetric_weight_grams: variant.volumetric_weight_grams,
          },
        })),
      });
      await announceChanged(ctx, 'product', String(product.id));
      return {
        status: 201,
        body: { ...product, variants: written.results as Plain[], category_ids: [], collection_ids: [], tag_ids: [] },
      };
    } catch (error) {
      await ctx.sdk.data.delete({ table: 'products', id: String(product.id) }).catch(() => undefined);
      mapDataError(error);
    }
  },

  async updateProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');

    let current: Row;
    try {
      current = (await ctx.sdk.data.get({ table: 'products', id })) as Row;
    } catch (error) {
      mapDataError(error);
    }

    const patch: Record<string, Plain> = {};
    if (body.title !== undefined) patch.title = textOf(body.title, 'title');
    if (body.handle !== undefined) patch.handle = handleOf(body.handle);
    if (body.status !== undefined) patch.status = statusOf(body.status, String(current.status));
    if (body.description !== undefined) patch.description = descriptionOf(body.description);
    if (body.images !== undefined) patch.images = imagesOf(body.images);
    if (body.product_type_id !== undefined) {
      if (body.product_type_id === null) {
        patch.product_type_id = null;
      } else {
        const typeId = textOf(body.product_type_id, 'product_type_id');
        try {
          await ctx.sdk.data.get({ table: 'product_types', id: typeId });
        } catch (error) {
          mapDataError(error);
        }
        patch.product_type_id = typeId;
      }
    }
    if (body.available !== undefined) patch.available = requiredBool(body.available, 'available', true);
    if (body.price_min_minor !== undefined) patch.price_min_minor = moneyOf(body.price_min_minor, 'price_min_minor');

    const renamed = patch.handle !== undefined && patch.handle !== current.handle;
    try {
      let updated: Row;
      if (renamed) {
        const written = await ctx.sdk.data.batch({
          operations: [
            { op: 'update', table: 'products', id, patch, expected_version: current.version },
            ...(await renameOperations(ctx, 'product', id, String(current.handle), String(patch.handle))),
          ],
        });
        updated = written.results[0] as Row;
      } else {
        updated = (await ctx.sdk.data.update({
          table: 'products',
          id,
          patch,
          expected_version: current.version,
        })) as Row;
      }
      await announceChanged(ctx, 'product', id);
      const full = await productWithVariants(ctx, updated);
      return { status: 200, body: { ...full, variants: full.variants as Plain[] } };
    } catch (error) {
      mapDataError(error);
    }
  },

  listProducts,
  listStoreProducts,
  getStoreProduct,
  getStoreProductByHandle,
  getStoreCollectionByHandle,
  searchStoreProducts,
  listHandleRedirects,
  deleteHandleRedirect,
  updateCollection,
  listStoreCategories,
  listStoreCollections,

  async getProduct(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    try {
      const product = (await ctx.sdk.data.get({ table: 'products', id })) as Row;
      const full = await productWithVariants(ctx, product);
      return { status: 200, body: { ...full, variants: full.variants as Plain[] } };
    } catch (error) {
      mapDataError(error);
    }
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
      const weightGrams = Number(variant.weight_grams ?? 0);
      const volumetric = variant.volumetric_weight_grams ?? null;
      items.push({
        id: variant.id,
        product_id: variant.product_id,
        sku: variant.sku,
        options: variant.options ?? null,
        requires_shipping: variant.requires_shipping !== false,
        tax_class: String(variant.tax_class ?? 'standard'),
        weight_grams: weightGrams,
        length_mm: variant.length_mm ?? null,
        width_mm: variant.width_mm ?? null,
        height_mm: variant.height_mm ?? null,
        origin_country: variant.origin_country ?? null,
        customs_code: variant.customs_code ?? null,
        volumetric_weight_grams: volumetric,
        chargeable_weight_grams: Math.max(weightGrams, Number(volumetric ?? 0)),
        product_title: title,
      });
    }
    return { items };
  },

  updateVariant,
  setProductLinks,
  replaceOptionValues,

  createCategory: (request: Record<string, Plain>, ctx: PluginContext) => createEntity('categories', request, ctx),
  listCategories: (request: Record<string, Plain>, ctx: PluginContext) => listEntities('categories', request, ctx),
  getCategory: (request: Record<string, Plain>, ctx: PluginContext) => getEntity('categories', request, ctx),
  deleteCategory: (request: Record<string, Plain>, ctx: PluginContext) => deleteEntity('categories', request, ctx),

  createCollection: (request: Record<string, Plain>, ctx: PluginContext) => createEntity('collections', request, ctx),
  listCollections: (request: Record<string, Plain>, ctx: PluginContext) => listEntities('collections', request, ctx),
  getCollection: (request: Record<string, Plain>, ctx: PluginContext) => getEntity('collections', request, ctx),
  deleteCollection: (request: Record<string, Plain>, ctx: PluginContext) => deleteEntity('collections', request, ctx),

  createTag: (request: Record<string, Plain>, ctx: PluginContext) => createEntity('tags', request, ctx),
  listTags: (request: Record<string, Plain>, ctx: PluginContext) => listEntities('tags', request, ctx),
  getTag: (request: Record<string, Plain>, ctx: PluginContext) => getEntity('tags', request, ctx),
  deleteTag: (request: Record<string, Plain>, ctx: PluginContext) => deleteEntity('tags', request, ctx),

  createProductType: (request: Record<string, Plain>, ctx: PluginContext) =>
    createEntity('product-types', request, ctx),
  listProductTypes: (request: Record<string, Plain>, ctx: PluginContext) => listEntities('product-types', request, ctx),
  getProductType: (request: Record<string, Plain>, ctx: PluginContext) => getEntity('product-types', request, ctx),
  deleteProductType: (request: Record<string, Plain>, ctx: PluginContext) =>
    deleteEntity('product-types', request, ctx),

  matchProducts,
  onPriceChanged,
  onStockChanged,
};
