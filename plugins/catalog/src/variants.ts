import type { Plain, PluginContext } from '#sdk';
import {
  announceChanged,
  asRecord,
  countryOf,
  customsOf,
  dimensionOf,
  fail,
  mapDataError,
  optionsOf,
  type Row,
  requiredBool,
  strictInt,
  textOf,
  volumetricGrams,
} from './shared.ts';

export async function volumetricDivisor(ctx: PluginContext): Promise<number> {
  const raw = await ctx.sdk.settings.get('volumetric_divisor');
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 ? raw : 5000;
}

export type VariantInput = {
  sku: string;
  options: Record<string, string>;
  requires_shipping: boolean;
  tax_class: string;
  weight_grams: number;
  length_mm: number | null;
  width_mm: number | null;
  height_mm: number | null;
  origin_country: string | null;
  customs_code: string | null;
  volumetric_weight_grams: number | null;
};

export function variantFields(row: Record<string, Plain>, label: string, divisor: number): VariantInput {
  const length = dimensionOf(row.length_mm, `${label}.length_mm`);
  const width = dimensionOf(row.width_mm, `${label}.width_mm`);
  const height = dimensionOf(row.height_mm, `${label}.height_mm`);
  return {
    sku: textOf(row.sku, `${label}.sku`),
    options: optionsOf(row.options, `${label}.options`),
    requires_shipping: requiredBool(row.requires_shipping, `${label}.requires_shipping`, true),
    tax_class: typeof row.tax_class === 'string' && row.tax_class !== '' ? row.tax_class : 'standard',
    weight_grams: strictInt(row.weight_grams, `${label}.weight_grams`, 0),
    length_mm: length,
    width_mm: width,
    height_mm: height,
    origin_country: countryOf(row.origin_country, `${label}.origin_country`),
    customs_code: customsOf(row.customs_code, `${label}.customs_code`),
    volumetric_weight_grams: volumetricGrams(length, width, height, divisor),
  };
}

export async function updateVariant(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const productId = textOf(params.id, 'id');
  const variantId = textOf(params.variant_id, 'variant_id');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  let current: Row;
  try {
    current = (await ctx.sdk.data.get({ table: 'variants', id: variantId })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  if (String(current.product_id) !== productId) throw fail('not_found', `variant ${variantId} was not found`);
  const merged: Record<string, Plain> = {
    sku: current.sku,
    options: current.options,
    requires_shipping: current.requires_shipping,
    tax_class: current.tax_class,
    weight_grams: current.weight_grams,
    length_mm: current.length_mm,
    width_mm: current.width_mm,
    height_mm: current.height_mm,
    origin_country: current.origin_country,
    customs_code: current.customs_code,
    ...body,
  };
  const next = variantFields(merged, 'variant', await volumetricDivisor(ctx));
  try {
    const updated = (await ctx.sdk.data.update({
      table: 'variants',
      id: variantId,
      patch: next,
      expected_version: current.version,
    })) as Row;
    await announceChanged(ctx, 'product', productId);
    return { status: 200, body: updated };
  } catch (error) {
    mapDataError(error);
  }
}
