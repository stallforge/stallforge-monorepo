import type { Plain, PluginContext } from '#sdk';
import { fail, type Row } from './shared.ts';

const CURRENCY = /^[A-Z]{3}$/;
/** A product lists at most 200 variants in the public view; the price lookup never asks for more. */
const MAX_VARIANTS = 200;
/** The pricing service refuses more than 100 lines in one price_lines call. */
const PRICE_LINES_CAP = 100;

export type PublicPrice = { currency: string; min: string; max: string } | null;
type PricedLine = { variant_id: string; unit_price: string };

const codeOf = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;

/** Reads the optional currency of a public request; a bad value is refused, not ignored. */
export function currencyOf(query: Record<string, Plain> | null | undefined): string | null {
  const raw = query?.currency;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !CURRENCY.test(raw)) {
    throw fail('bad_input', 'currency must be three capital letters');
  }
  return raw;
}

/** The stored price bounds of one product in one currency, or null. */
export async function productPrice(
  ctx: PluginContext,
  productId: string,
  currency: string | null,
): Promise<PublicPrice> {
  if (currency === null) return null;
  const page = await ctx.sdk.data.list({
    table: 'product_prices',
    where: { product_id: productId, currency },
    limit: 1,
  });
  const row = (page.items as Row[])[0];
  if (row === undefined) return null;
  return { currency, min: String(row.min_minor), max: String(row.max_minor) };
}

async function priceLines(ctx: PluginContext, currency: string, ids: string[]): Promise<PricedLine[]> {
  if (ids.length === 0) return [];
  const answer = (await ctx.sdk.plugins.call({
    plugin: 'pricing',
    service: 'price_lines',
    input: { currency, lines: ids.map((variant_id) => ({ variant_id, quantity: 1 })) },
  })) as { lines?: PricedLine[] };
  return Array.isArray(answer?.lines) ? answer.lines : [];
}

/**
 * Variant prices for quantity 1 through the pricing service. One batched call first (chunked to the
 * pricing line cap). A quantity rule that refuses quantity 1 (`bad_input`) leaves every variant
 * without a price. A missing price (`not_found`) fails the whole call, so each variant is asked
 * alone and the unpriced ones are left out.
 */
export async function variantPrices(
  ctx: PluginContext,
  variantIds: string[],
  currency: string | null,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (currency === null || variantIds.length === 0) return out;
  const ids = variantIds.slice(0, MAX_VARIANTS);
  try {
    for (let at = 0; at < ids.length; at += PRICE_LINES_CAP) {
      const chunk = ids.slice(at, at + PRICE_LINES_CAP);
      for (const line of await priceLines(ctx, currency, chunk)) {
        out.set(String(line.variant_id), String(line.unit_price));
      }
    }
    return out;
  } catch (error) {
    if (codeOf(error) === 'bad_input') return new Map();
    if (codeOf(error) !== 'not_found') throw error;
  }
  out.clear();
  for (const id of ids) {
    try {
      for (const line of await priceLines(ctx, currency, [id])) {
        out.set(String(line.variant_id), String(line.unit_price));
      }
    } catch (error) {
      if (codeOf(error) !== 'not_found' && codeOf(error) !== 'bad_input') throw error;
    }
  }
  return out;
}
