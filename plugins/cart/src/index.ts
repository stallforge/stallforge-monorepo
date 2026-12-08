import type { Plain, PluginContext, PluginModule } from '#sdk';
import { exponentFor, parseMinor, roundDiv } from '#sdk/money';
import {
  destinationFromAddress,
  normalizeEmail,
  readStoredAddress,
  type StoredAddress,
  taxDestination,
} from './addresses.ts';
import { evaluateRules, parseRule, type RuleLine } from './discounts.ts';
import { announceCart } from './events.ts';
import { parseGroupIds, readGroupIds, writeGroupIds } from './tax-context.ts';
import { totals } from './totals.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const BP = 10000n;
const MAX_LINES = 100;
const MAX_QUANTITY = 100000;
// UUIDv7 in contracts keeps a 48-bit timestamp, a 12-bit sequence and a 2-bit variant; 62 random bits remain.
const CART_ID_RANDOM_BITS = 62;
const CART_ID_MIN_RANDOM_BITS = 80;
const CART_NEEDS_TOKEN = CART_ID_RANDOM_BITS < CART_ID_MIN_RANDOM_BITS;

export type PricedLine = {
  line_id: string;
  unit_price: string;
  quantity: number;
  includes_tax: boolean;
  tax_class: string | null;
  /** Pre-tax discount share in minor units; defaults to "0". */
  discount?: string;
};
export type SlotTaxLine = {
  line_id: string;
  tax: string;
  rate_bps: number;
  name: string;
  jurisdiction?: string | null;
  rounding?: string;
};
export type TaxLine = {
  jurisdiction: string | null;
  rate_bps: number;
  tax: string;
  rounding: string | null;
  name: string;
};
export type TaxedLine = {
  line_id: string;
  quantity: number;
  unit_price: string;
  includes_tax: boolean;
  tax_class: string | null;
  net: string;
  tax: string;
  line_total: string;
  tax_lines: TaxLine[];
};
export type TaxedCart = {
  lines: TaxedLine[];
  subtotal: string;
  shipping: string;
  shipping_tax: string;
  tax_total: string;
  total: string;
};

/** Inclusive prices: round the tax share of the gross; net is the remainder. */
export function splitInclusive(gross: bigint, rateBps: number): { net: bigint; tax: bigint } {
  const rate = BigInt(rateBps);
  const tax = roundDiv(gross * rate, BP + rate, 'half_up');
  return { net: gross - tax, tax };
}

/**
 * Combine priced lines with the tax slot answer.
 * Inclusive lines keep the listed price; exclusive lines add tax on top.
 */
export function applyTax(
  lines: PricedLine[],
  slotLines: SlotTaxLine[],
  shipping: { amount: string; tax: string } | null,
): TaxedCart {
  if (slotLines.length !== lines.length) {
    throw fail('internal_error', 'the tax provider answered for a different set of lines');
  }
  const byId = new Map(slotLines.map((entry) => [entry.line_id, entry]));
  if (byId.size !== slotLines.length) {
    throw fail('internal_error', 'the tax provider repeated a line');
  }

  let subtotal = 0n;
  let taxTotal = 0n;
  const taxed = lines.map((line): TaxedLine => {
    const answer = byId.get(line.line_id);
    if (answer === undefined) {
      throw fail('internal_error', `the tax provider gave no result for line ${line.line_id}`);
    }
    const gross = parseMinor(line.unit_price, 'unit_price') * BigInt(line.quantity);
    const discount = parseMinor(line.discount ?? '0', 'discount');
    if (discount > gross) throw fail('internal_error', `the discount on line ${line.line_id} exceeds its amount`);
    let net = gross;
    let tax: bigint;
    let taxLine: TaxLine;
    if (line.includes_tax) {
      // Net stays pre-discount so totals() subtracts the discount exactly once.
      const split = splitInclusive(gross - discount, answer.rate_bps);
      net = split.net + discount;
      tax = split.tax;
      taxLine = {
        jurisdiction: answer.jurisdiction ?? null,
        rate_bps: answer.rate_bps,
        tax: tax.toString(),
        rounding: 'half_up',
        name: answer.name,
      };
    } else {
      tax = parseMinor(answer.tax, 'tax');
      taxLine = {
        jurisdiction: answer.jurisdiction ?? null,
        rate_bps: answer.rate_bps,
        tax: answer.tax,
        rounding: answer.rounding ?? null,
        name: answer.name,
      };
    }
    subtotal += net;
    taxTotal += tax;
    return {
      line_id: line.line_id,
      quantity: line.quantity,
      unit_price: line.unit_price,
      includes_tax: line.includes_tax,
      tax_class: line.tax_class,
      net: net.toString(),
      tax: tax.toString(),
      line_total: (net + tax).toString(),
      tax_lines: [taxLine],
    };
  });

  const shippingAmount = shipping === null ? 0n : parseMinor(shipping.amount, 'shipping');
  const shippingTax = shipping === null ? 0n : parseMinor(shipping.tax, 'shipping_tax');
  taxTotal += shippingTax;
  return {
    lines: taxed,
    subtotal: subtotal.toString(),
    shipping: shippingAmount.toString(),
    shipping_tax: shippingTax.toString(),
    tax_total: taxTotal.toString(),
    total: (subtotal + shippingAmount + taxTotal).toString(),
  };
}

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function lineQuantity(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_QUANTITY) {
    throw fail('bad_input', `${label} must be an integer from 1 to ${MAX_QUANTITY}`);
  }
  return value;
}

function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

function currencyOf(value: unknown): string {
  const code = textOf(value, 'currency').toUpperCase();
  try {
    exponentFor(code);
  } catch {
    throw fail('bad_input', `currency ${code} is not a known ISO code`);
  }
  return code;
}

async function loadCart(ctx: PluginContext, cartId: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'carts', id: cartId })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `cart ${cartId} was not found`);
    throw error;
  }
}

async function linesFor(ctx: PluginContext, cartId: string): Promise<Row[]> {
  const page = await ctx.sdk.data.list({
    table: 'cart_lines',
    where: { cart_id: cartId },
    limit: 200,
  });
  return page.items as Row[];
}

/** A set-only adjust needs no expected version; housekeeping prunes by this stamp. */
async function touchCart(ctx: PluginContext, cartId: string): Promise<void> {
  await ctx.sdk.data.adjust({ table: 'carts', id: cartId, set: { last_touched_at: new Date().toISOString() } });
}

async function deleteIfPresent(ctx: PluginContext, table: string, id: string, expectedVersion?: number) {
  try {
    await ctx.sdk.data.delete(
      expectedVersion === undefined ? { table, id } : { table, id, expected_version: expectedVersion },
    );
    return true;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') return false;
    throw error;
  }
}

async function adjustmentsFor(ctx: PluginContext, cartId: string): Promise<Row[]> {
  const page = await ctx.sdk.data.list({
    table: 'cart_adjustments',
    where: { cart_id: cartId },
    limit: 200,
  });
  return page.items as Row[];
}

function positiveAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || value === '0' || /^0\d/.test(value)) {
    throw fail('bad_input', `${label} must be a positive digit string`);
  }
  return value;
}

function adjustmentLabel(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'label must be a string');
  const label = value.trim();
  if (label.length < 1 || label.length > 200) {
    throw fail('bad_input', 'label must be between 1 and 200 characters');
  }
  return label;
}

function minorProduct(unitPrice: string, quantity: number): string {
  return String(parseMinor(unitPrice, 'unit_price') * BigInt(quantity));
}

function variantRequiresShipping(variant: Record<string, Plain> | undefined): boolean {
  if (variant === undefined) return true;
  return variant.requires_shipping !== false;
}

function parcelWeightGrams(variant: Record<string, Plain> | undefined): number {
  if (variant === undefined) return 0;
  return Number(variant.chargeable_weight_grams ?? variant.weight_grams ?? 0);
}

async function parcelsFor(ctx: PluginContext, cart: Row): Promise<Array<{ weight_grams: number }>> {
  const priced = await pricedLines(ctx, cart);
  let total = 0;
  for (const line of priced.lines) {
    const variant = priced.variants.get(line.variant_id);
    if (variantRequiresShipping(variant)) total += parcelWeightGrams(variant) * line.quantity;
  }
  return [{ weight_grams: total }];
}

async function priceOneLine(ctx: PluginContext, currency: string, variantId: string, quantity: number): Promise<void> {
  await ctx.sdk.plugins.call({
    plugin: 'pricing',
    service: 'price_lines',
    input: { currency, lines: [{ variant_id: variantId, quantity }] },
  });
}

async function validateAddressThroughCustomers(
  ctx: PluginContext,
  raw: unknown,
  label: string,
): Promise<StoredAddress> {
  const body = asRecord(raw);
  if (body === null) throw fail('bad_input', `${label} must be an object`);
  try {
    const result = (await ctx.sdk.plugins.call({
      plugin: 'customers',
      service: 'validate_address',
      input: { address: body },
    })) as { address?: Record<string, Plain>; formatted?: string };
    const address = asRecord(result.address);
    if (address === null || typeof result.formatted !== 'string') {
      throw fail('internal_error', `${label} validation returned an unexpected shape`);
    }
    return {
      first_name: String(address.first_name ?? ''),
      last_name: String(address.last_name ?? ''),
      company: address.company === null || address.company === undefined ? null : String(address.company),
      line1: String(address.line1 ?? ''),
      line2: address.line2 === null || address.line2 === undefined ? null : String(address.line2),
      city: String(address.city ?? ''),
      region:
        address.region === null || address.region === undefined || address.region === ''
          ? null
          : String(address.region),
      postal_code: String(address.postal_code ?? ''),
      country: String(address.country ?? ''),
      phone: address.phone === null || address.phone === undefined ? null : String(address.phone),
      formatted: result.formatted,
    };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'bad_input') throw error;
    throw error;
  }
}

/** Priced line totals only — no tax, no shipping, so fulfillment can call this without a cycle. */
async function pricedLines(
  ctx: PluginContext,
  cart: Row,
): Promise<{
  currency: string;
  subtotal: string;
  lines: Array<{
    variant_id: string;
    quantity: number;
    unit_price: string;
    includes_tax: boolean;
    tax_class: string;
    gross: string;
  }>;
  variants: Map<string, Record<string, Plain>>;
}> {
  const currency = String(cart.currency);
  const rows = await linesFor(ctx, String(cart.id));
  if (rows.length === 0) {
    return { currency, subtotal: '0', lines: [], variants: new Map() };
  }
  const lineInputs = rows.map((line) => ({
    variant_id: String(line.variant_id),
    quantity: Number(line.quantity),
  }));
  const ids = lineInputs.map((line) => line.variant_id);
  const variants = (await ctx.sdk.plugins.call({
    plugin: 'catalog',
    service: 'get_variants',
    input: { ids },
  })) as { items?: Array<Record<string, Plain>> };
  const byId = new Map((variants.items ?? []).map((item) => [String(item.id), item]));
  for (const line of lineInputs) {
    if (!byId.has(line.variant_id)) {
      throw fail('not_found', `variant ${line.variant_id} was not found`, { variant_id: line.variant_id });
    }
  }
  const priced = (await ctx.sdk.plugins.call({
    plugin: 'pricing',
    service: 'price_lines',
    input: { currency, lines: lineInputs },
  })) as {
    lines?: Array<{
      variant_id: string;
      quantity: number;
      unit_price: string;
      includes_tax?: boolean;
    }>;
  };
  const priceByVariant = new Map((priced.lines ?? []).map((line) => [line.variant_id, line]));
  const lines: Array<{
    variant_id: string;
    quantity: number;
    unit_price: string;
    includes_tax: boolean;
    tax_class: string;
    gross: string;
  }> = [];
  let subtotal = 0n;
  for (const line of lineInputs) {
    const price = priceByVariant.get(line.variant_id);
    if (!price) {
      throw fail('not_found', `no price for variant ${line.variant_id} in ${currency}`, {
        variant_id: line.variant_id,
      });
    }
    const variant = byId.get(line.variant_id);
    if (!variant) {
      throw fail('not_found', `variant ${line.variant_id} was not found`, { variant_id: line.variant_id });
    }
    const unitPrice = String(price.unit_price);
    const gross = minorProduct(unitPrice, line.quantity);
    subtotal += parseMinor(gross, 'gross');
    lines.push({
      variant_id: line.variant_id,
      quantity: line.quantity,
      unit_price: unitPrice,
      includes_tax: price.includes_tax === true,
      tax_class: String(variant.tax_class ?? 'standard'),
      gross,
    });
  }
  return { currency, subtotal: subtotal.toString(), lines, variants: byId };
}

function cartCountryFallback(cart: Row): Plain {
  const country = String(cart.country);
  const region = cart.region === null || cart.region === undefined || cart.region === '' ? null : String(cart.region);
  return region === null ? { country } : { country, region };
}

async function listShippingRates(
  ctx: PluginContext,
  cart: Row,
  provider: string,
  parcels: Array<{ weight_grams: number }>,
  destination: Plain,
): Promise<Array<{ rate_id: string; amount: string; currency: string; label?: string }>> {
  const rates = (await ctx.sdk.slots.call({
    slot: 'fulfillment',
    handler: 'listRates',
    provider,
    input: {
      order_id: String(cart.id),
      destination,
      parcels,
    },
  })) as { rates?: Array<{ rate_id: string; amount: string; currency: string; label?: string }> };
  return rates.rates ?? [];
}

function shippingDestination(cart: Row): Plain {
  const stored = readStoredAddress(cart.shipping_address);
  if (stored !== null) return destinationFromAddress(stored);
  return cartCountryFallback(cart);
}

function requestHeaders(request: Record<string, Plain>): Record<string, string> {
  const raw = asRecord(request.headers) ?? {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
  }
  return out;
}

async function hashCartToken(ctx: PluginContext, token: string): Promise<string> {
  return ctx.sdk.crypto.sha256({ data_text: token });
}

async function requireCartToken(request: Record<string, Plain>, ctx: PluginContext, cartId: string): Promise<Row> {
  const cart = await loadCart(ctx, cartId);
  if (!CART_NEEDS_TOKEN) return cart;
  const token = requestHeaders(request)['x-cart-token'];
  const stored = typeof cart.token_hash === 'string' ? cart.token_hash : '';
  if (!token || stored === '') throw fail('forbidden', 'a cart token is required');
  const provided = await hashCartToken(ctx, token);
  const matched = await ctx.sdk.crypto.compare({ a: provided, b: stored });
  if (!matched) throw fail('forbidden', 'a cart token is required');
  return cart;
}

async function storeCartView(ctx: PluginContext, cartId: string): Promise<Plain> {
  const cart = await loadCart(ctx, cartId);
  const empty: Plain = {
    id: cartId,
    email: cart.email ?? null,
    currency: String(cart.currency),
    shipping_address: cart.shipping_address ?? null,
    billing_address: cart.billing_address ?? null,
    shipping_option_id: cart.shipping_option_id ?? null,
    lines: [],
    subtotal: '0',
    shipping: '0',
    tax: '0',
    discount_total: '0',
    adjustments: [],
    total: '0',
  };
  const lineRows = await linesFor(ctx, cartId);
  if (lineRows.length === 0) return empty;

  try {
    const snap = (await handlers.snapshot({ cart_id: cartId }, ctx)) as Record<string, Plain>;
    const lines = Array.isArray(snap.lines) ? snap.lines : [];
    return {
      id: cartId,
      email: snap.email ?? null,
      currency: String(snap.currency ?? cart.currency),
      shipping_address: snap.shipping_address ?? null,
      billing_address: snap.billing_address ?? null,
      shipping_option_id: snap.shipping_option_id ?? null,
      lines: lines.map((entry) => {
        const line = asRecord(entry) ?? {};
        return {
          line_id: String(line.line_id ?? ''),
          variant_id: String(line.variant_id ?? ''),
          title: String(line.title ?? ''),
          sku: String(line.sku ?? ''),
          quantity: Number(line.quantity ?? 0),
          unit_price: String(line.unit_price ?? '0'),
          line_total: String(line.line_total ?? '0'),
        };
      }),
      subtotal: String(snap.subtotal ?? '0'),
      shipping: String(snap.shipping ?? '0'),
      tax: String(snap.tax ?? '0'),
      discount_total: String(snap.discount_total ?? '0'),
      adjustments: (Array.isArray(snap.adjustments) ? snap.adjustments : []).map((entry) => {
        const adjustment = asRecord(entry) ?? {};
        return {
          kind: String(adjustment.kind ?? ''),
          label: String(adjustment.label ?? ''),
          amount: String(adjustment.amount ?? '0'),
        };
      }),
      total: String(snap.total ?? '0'),
    };
  } catch {
    const priced = await pricedLines(ctx, cart);
    return {
      id: cartId,
      email: cart.email ?? null,
      currency: priced.currency,
      shipping_address: cart.shipping_address ?? null,
      billing_address: cart.billing_address ?? null,
      shipping_option_id: cart.shipping_option_id ?? null,
      lines: priced.lines.map((line, index) => {
        const variant = priced.variants.get(line.variant_id);
        return {
          line_id: `l${index + 1}`,
          variant_id: line.variant_id,
          title: String(variant?.product_title ?? ''),
          sku: String(variant?.sku ?? ''),
          quantity: line.quantity,
          unit_price: line.unit_price,
          line_total: line.gross,
        };
      }),
      subtotal: priced.subtotal,
      shipping: '0',
      tax: '0',
      discount_total: '0',
      adjustments: [],
      total: priced.subtotal,
    };
  }
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('housekeeping.run', 'onHousekeepingRun');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async createCart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['currency', 'country', 'region'], 'body');
    const currency = currencyOf(body.currency);
    const country = textOf(body.country, 'country').toUpperCase();
    let region: string | null = null;
    if (body.region !== undefined && body.region !== null) {
      const value = textOf(body.region, 'region').toUpperCase();
      if (!/^[A-Z0-9-]{1,10}$/.test(value)) {
        throw fail('bad_input', 'region must be an ISO 3166-2 style code in capitals');
      }
      region = value;
    }
    const created = (await ctx.sdk.data.insert({
      table: 'carts',
      row: {
        currency,
        country,
        region,
        shipping_option_id: null,
        shipping_provider: null,
        email: null,
        shipping_address: null,
        billing_address: null,
        customer_id: null,
        token_hash: null,
        last_touched_at: new Date().toISOString(),
      },
    })) as Row;
    await announceCart(ctx, created, 'created');
    return { status: 201, body: created };
  },

  async getCart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await loadCart(ctx, cartId);
    const lines = await linesFor(ctx, cartId);
    return {
      status: 200,
      body: {
        id: cart.id,
        currency: cart.currency,
        country: cart.country,
        region: cart.region ?? null,
        shipping_option_id: cart.shipping_option_id,
        shipping_provider: cart.shipping_provider,
        email: cart.email,
        customer_id: cart.customer_id ?? null,
        shipping_address: cart.shipping_address ?? null,
        billing_address: cart.billing_address ?? null,
        lines: lines.map((line) => ({
          id: line.id,
          variant_id: line.variant_id,
          quantity: line.quantity,
        })),
      },
    };
  },

  async addLine(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['variant_id', 'quantity'], 'body');
    const variantId = textOf(body.variant_id, 'variant_id');
    const quantity = lineQuantity(body.quantity, 'quantity');

    const existing = await ctx.sdk.data.list({
      table: 'cart_lines',
      where: { cart_id: cartId, variant_id: variantId },
      limit: 1,
    });
    const prior = existing.items[0] as Row | undefined;
    if (prior) {
      const nextQuantity = Number(prior.quantity) + quantity;
      if (nextQuantity > MAX_QUANTITY) {
        throw fail('bad_input', `quantity must be an integer from 1 to ${MAX_QUANTITY}`);
      }
      await priceOneLine(ctx, String(cart.currency), variantId, nextQuantity);
      const updated = (await ctx.sdk.data.update({
        table: 'cart_lines',
        id: String(prior.id),
        patch: { quantity: nextQuantity },
        expected_version: prior.version,
      })) as Row;
      await touchCart(ctx, cartId);
      await announceCart(ctx, cart, 'lines');
      return { status: 200, body: updated };
    }

    const all = await linesFor(ctx, cartId);
    if (all.length >= MAX_LINES) {
      throw fail('bad_input', `a cart holds at most ${MAX_LINES} lines`);
    }
    await priceOneLine(ctx, String(cart.currency), variantId, quantity);
    const created = (await ctx.sdk.data.insert({
      table: 'cart_lines',
      row: { cart_id: cartId, variant_id: variantId, quantity },
    })) as Row;
    await touchCart(ctx, cartId);
    await announceCart(ctx, cart, 'lines');
    return { status: 201, body: created };
  },

  async putLine(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const cartId = textOf(params.id, 'id');
    const variantId = textOf(params.variant_id, 'variant_id');
    const cart = await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['quantity'], 'body');
    const quantity = lineQuantity(body.quantity, 'quantity');

    const existing = await ctx.sdk.data.list({
      table: 'cart_lines',
      where: { cart_id: cartId, variant_id: variantId },
      limit: 1,
    });
    const prior = existing.items[0] as Row | undefined;
    await priceOneLine(ctx, String(cart.currency), variantId, quantity);
    if (prior) {
      const updated = (await ctx.sdk.data.update({
        table: 'cart_lines',
        id: String(prior.id),
        patch: { quantity },
        expected_version: prior.version,
      })) as Row;
      await touchCart(ctx, cartId);
      await announceCart(ctx, cart, 'lines');
      return { status: 200, body: updated };
    }
    const all = await linesFor(ctx, cartId);
    if (all.length >= MAX_LINES) {
      throw fail('bad_input', `a cart holds at most ${MAX_LINES} lines`);
    }
    const created = (await ctx.sdk.data.insert({
      table: 'cart_lines',
      row: { cart_id: cartId, variant_id: variantId, quantity },
    })) as Row;
    await touchCart(ctx, cartId);
    await announceCart(ctx, cart, 'lines');
    return { status: 201, body: created };
  },

  async deleteLine(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const cartId = textOf(params.id, 'id');
    const variantId = textOf(params.variant_id, 'variant_id');
    const cart = await loadCart(ctx, cartId);
    const existing = await ctx.sdk.data.list({
      table: 'cart_lines',
      where: { cart_id: cartId, variant_id: variantId },
      limit: 1,
    });
    const prior = existing.items[0] as Row | undefined;
    if (!prior) throw fail('not_found', `line for variant ${variantId} was not found`, { variant_id: variantId });
    await ctx.sdk.data.delete({ table: 'cart_lines', id: String(prior.id) });
    await touchCart(ctx, cartId);
    await announceCart(ctx, cart, 'lines');
    return { status: 200, body: { deleted: true, variant_id: variantId } };
  },

  async putAddresses(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['email', 'shipping_address', 'billing_address'], 'body');

    const patch: Record<string, Plain> = {};
    if (body.email === null) {
      patch.email = null;
    } else if (body.email !== undefined) {
      patch.email = normalizeEmail(body.email);
    }
    if (body.shipping_address !== undefined && body.shipping_address !== null) {
      patch.shipping_address = (await validateAddressThroughCustomers(
        ctx,
        body.shipping_address,
        'shipping_address',
      )) as unknown as Plain;
    }
    if (body.billing_address !== undefined && body.billing_address !== null) {
      patch.billing_address = (await validateAddressThroughCustomers(
        ctx,
        body.billing_address,
        'billing_address',
      )) as unknown as Plain;
    }
    if (Object.keys(patch).length === 0) {
      throw fail('bad_input', 'body must include email, shipping_address or billing_address');
    }

    const updated = (await ctx.sdk.data.update({
      table: 'carts',
      id: cartId,
      patch,
      expected_version: cart.version,
    })) as Row;
    await touchCart(ctx, cartId);
    const change = Object.keys(patch).length === 1 && Object.hasOwn(patch, 'email') ? 'contact' : 'addresses';
    await announceCart(ctx, updated, change);
    return { status: 200, body: updated };
  },

  async putShipping(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['option_id'], 'body');
    const optionId = textOf(body.option_id, 'option_id');
    const provider = 'shipping-manual';
    const rates = await listShippingRates(ctx, cart, provider, await parcelsFor(ctx, cart), shippingDestination(cart));
    if (!rates.some((rate) => rate.rate_id === optionId)) {
      throw fail('bad_input', `shipping option ${optionId} is not offered for this destination`, {
        option_id: optionId,
      });
    }
    const updated = (await ctx.sdk.data.update({
      table: 'carts',
      id: cartId,
      patch: {
        shipping_option_id: optionId,
        shipping_provider: provider,
      },
      expected_version: cart.version,
    })) as Row;
    await touchCart(ctx, cartId);
    await announceCart(ctx, updated, 'shipping');
    return { status: 200, body: updated };
  },

  async subtotal(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const cartId = textOf(body.cart_id, 'cart_id');
    const cart = await loadCart(ctx, cartId);
    const priced = await pricedLines(ctx, cart);
    return {
      subtotal: priced.subtotal,
      currency: priced.currency,
      customer_id: cart.customer_id ?? null,
      requires_shipping: priced.lines.some((line) => variantRequiresShipping(priced.variants.get(line.variant_id))),
      lines: priced.lines.map((line) => ({
        variant_id: line.variant_id,
        product_id: String(priced.variants.get(line.variant_id)?.product_id ?? ''),
        quantity: line.quantity,
        gross: line.gross,
      })),
    };
  },

  async snapshot(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const cartId = textOf(body.cart_id, 'cart_id');
    const cart = await loadCart(ctx, cartId);
    const currency = String(cart.currency);
    const priced = await pricedLines(ctx, cart);
    if (priced.lines.length === 0) throw fail('bad_input', 'a cart with no lines cannot be snapshotted');

    const requiresShipping = priced.lines.some((line) => variantRequiresShipping(priced.variants.get(line.variant_id)));
    const shippingAddress = readStoredAddress(cart.shipping_address);
    const billingAddress = readStoredAddress(cart.billing_address);
    const shipTo = taxDestination(requiresShipping, shippingAddress, billingAddress);

    type DraftLine = {
      line_id: string;
      variant_id: string;
      title: string;
      sku: string;
      quantity: number;
      unit_price: string;
      includes_tax: boolean;
      tax_class: string;
      gross: string;
    };
    const draftLines: DraftLine[] = [];
    const taxInputLines: Array<{ line_id: string; amount: string; tax_class: string; quantity: number }> = [];
    const pricedForTax: PricedLine[] = [];
    let shippingWeight = 0;
    for (const [index, line] of priced.lines.entries()) {
      const variant = priced.variants.get(line.variant_id);
      if (!variant) {
        throw fail('not_found', `variant ${line.variant_id} was not found`, { variant_id: line.variant_id });
      }
      const lineId = `l${index + 1}`;
      draftLines.push({
        line_id: lineId,
        variant_id: line.variant_id,
        title: String(variant.product_title ?? ''),
        sku: String(variant.sku ?? ''),
        quantity: line.quantity,
        unit_price: line.unit_price,
        includes_tax: line.includes_tax,
        tax_class: line.tax_class,
        gross: line.gross,
      });
      taxInputLines.push({
        line_id: lineId,
        amount: line.gross,
        tax_class: line.tax_class,
        quantity: line.quantity,
      });
      pricedForTax.push({
        line_id: lineId,
        unit_price: line.unit_price,
        quantity: line.quantity,
        includes_tax: line.includes_tax,
        tax_class: line.tax_class,
      });
      if (variantRequiresShipping(variant)) {
        shippingWeight += parcelWeightGrams(variant) * line.quantity;
      }
    }

    const optionId =
      cart.shipping_option_id === null || cart.shipping_option_id === undefined
        ? null
        : String(cart.shipping_option_id);
    const provider =
      cart.shipping_provider === null || cart.shipping_provider === undefined
        ? 'shipping-manual'
        : String(cart.shipping_provider);

    let shipping = '0';
    let shippingProvider: string | null = null;
    if (requiresShipping) {
      if (shippingAddress === null) {
        throw fail('bad_input', 'shipping_address is required', { field: 'shipping_address' });
      }
      if (optionId === null) {
        throw fail('bad_input', 'a shipping option is required', { field: 'shipping_option_id' });
      }
      const rates = await listShippingRates(
        ctx,
        cart,
        provider,
        [{ weight_grams: shippingWeight }],
        destinationFromAddress(shippingAddress),
      );
      const match = rates.find((rate) => rate.rate_id === optionId);
      if (!match) throw fail('not_found', `shipping option ${optionId} was not found`, { option_id: optionId });
      shipping = String(match.amount);
      shippingProvider = provider;
    }

    const adjustmentRows = await adjustmentsFor(ctx, cartId);
    const isRuleRow = (row: Row) => row.rule !== null && row.rule !== undefined;
    const ruleLines: RuleLine[] = priced.lines.map((line) => ({
      variant_id: line.variant_id,
      product_id: String(priced.variants.get(line.variant_id)?.product_id ?? '') || null,
      gross: parseMinor(line.gross, 'gross'),
    }));
    const shippingMinor = requiresShipping ? parseMinor(shipping, 'shipping') : 0n;
    const evaluated = evaluateRules({
      rules: adjustmentRows.filter(isRuleRow).map((row) => ({ key: String(row.id), rule: parseRule(row.rule) })),
      lines: ruleLines,
      shipping: shippingMinor,
      now: new Date(),
    });
    for (const [index, entry] of taxInputLines.entries()) {
      const share = evaluated.line_discounts[index] ?? 0n;
      entry.amount = (parseMinor(entry.amount, 'amount') - share).toString();
    }
    for (const [index, entry] of pricedForTax.entries()) {
      entry.discount = (evaluated.line_discounts[index] ?? 0n).toString();
    }

    const customerId = typeof cart.customer_id === 'string' && cart.customer_id !== '' ? cart.customer_id : null;
    const taxCustomer =
      customerId === null ? null : { customer_id: customerId, group_ids: await readGroupIds(ctx, customerId) };

    const tax = (await ctx.sdk.slots.call({
      slot: 'tax',
      handler: 'calculate',
      input: {
        currency,
        ship_to: shipTo,
        lines: taxInputLines,
        shipping: requiresShipping ? (shippingMinor - evaluated.shipping_discount).toString() : shipping,
        ...(taxCustomer === null ? {} : { customer: taxCustomer }),
      },
    })) as {
      lines?: Array<{
        line_id: string;
        tax: string;
        rate_bps: number;
        name: string;
        jurisdiction?: string | null;
        rounding?: string;
      }>;
      shipping_tax?: string;
      total_tax?: string;
    };

    const slotLines: SlotTaxLine[] = (tax.lines ?? []).map((entry) => ({
      line_id: String(entry.line_id),
      tax: String(entry.tax),
      rate_bps: Number(entry.rate_bps),
      name: String(entry.name),
      jurisdiction: entry.jurisdiction ?? null,
      rounding: entry.rounding,
    }));
    const applied = applyTax(
      pricedForTax,
      slotLines,
      requiresShipping ? { amount: shipping, tax: String(tax.shipping_tax ?? '0') } : null,
    );
    const appliedById = new Map(applied.lines.map((line) => [line.line_id, line]));

    const snapLines = draftLines.map((draft) => {
      const taxed = appliedById.get(draft.line_id);
      if (taxed === undefined) {
        throw fail('internal_error', `missing tax result for line ${draft.line_id}`);
      }
      return {
        line_id: draft.line_id,
        variant_id: draft.variant_id,
        title: draft.title,
        sku: draft.sku,
        quantity: draft.quantity,
        unit_price: draft.unit_price,
        line_total: taxed.line_total,
        net: taxed.net,
        tax: taxed.tax,
        includes_tax: draft.includes_tax,
        tax_class: draft.tax_class,
        tax_lines: taxed.tax_lines,
      };
    });

    const adjustments: Array<{ kind: 'discount' | 'surcharge'; label: string; amount: string; source: string }> = [];
    // discount_code goes to orders only; storeCartView must not expose it.
    let discountCode: string | null = null;
    let codeDecided = false;
    for (const row of adjustmentRows) {
      if (isRuleRow(row)) {
        const amount = evaluated.amounts.get(String(row.id)) ?? 0n;
        if (amount === 0n) continue;
        if (!codeDecided) {
          discountCode = typeof row.code === 'string' ? row.code : null;
          codeDecided = true;
        }
        adjustments.push({
          kind: 'discount',
          label: String(row.label),
          amount: amount.toString(),
          source: String(row.source),
        });
        continue;
      }
      adjustments.push({
        kind: String(row.kind) as 'discount' | 'surcharge',
        label: String(row.label),
        amount: String(row.amount),
        source: String(row.source),
      });
    }
    const money = totals({
      lines: applied.lines.map((line) => ({ amount: line.net })),
      shipping: applied.shipping,
      tax: applied.tax_total,
      adjustments,
    });

    return {
      cart_id: cartId,
      currency,
      country: String(cart.country),
      ship_to: shipTo,
      requires_shipping: requiresShipping,
      shipping_option_id: requiresShipping ? optionId : null,
      shipping_provider: requiresShipping ? shippingProvider : null,
      email: cart.email ?? null,
      customer_id: cart.customer_id === null || cart.customer_id === undefined ? null : String(cart.customer_id),
      shipping_address: shippingAddress,
      billing_address: billingAddress,
      lines: snapLines,
      adjustments,
      subtotal: money.subtotal,
      shipping: money.shipping_total,
      tax: money.tax_total,
      shipping_tax: applied.shipping_tax,
      discount_total: money.discount_total,
      discount_code: discountCode,
      surcharge_total: money.surcharge_total,
      total: money.total,
    };
  },

  async setAdjustments(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    onlyKeys(body, ['cart_id', 'source', 'adjustments'], 'input');
    const cartId = textOf(body.cart_id, 'cart_id');
    await loadCart(ctx, cartId);
    const source = textOf(body.source, 'source');
    if (source.length > 100) throw fail('bad_input', 'source must be at most 100 characters');
    if (!Array.isArray(body.adjustments)) throw fail('bad_input', 'adjustments must be an array');

    const parsed: Array<{ kind: string; label: string; amount: string; rule: Plain; code: string | null }> = [];
    for (const [index, raw] of body.adjustments.entries()) {
      const row = asRecord(raw);
      if (row === null) throw fail('bad_input', `adjustments[${index}] must be an object`);
      onlyKeys(row, ['kind', 'label', 'amount', 'rule', 'code'], `adjustments[${index}]`);
      const kind = textOf(row.kind, `adjustments[${index}].kind`);
      if (kind !== 'discount' && kind !== 'surcharge') {
        throw fail('bad_input', `adjustments[${index}].kind must be discount or surcharge`);
      }
      const label = adjustmentLabel(row.label);
      if (row.rule === undefined) {
        if (row.code !== undefined) throw fail('bad_input', `adjustments[${index}].code is allowed only with a rule`);
        parsed.push({
          kind,
          label,
          amount: positiveAmount(row.amount, `adjustments[${index}].amount`),
          rule: null,
          code: null,
        });
        continue;
      }
      if (kind !== 'discount') throw fail('bad_input', `adjustments[${index}].rule is allowed only on a discount`);
      const rule = parseRule(row.rule);
      let code: string | null = null;
      if (row.code !== undefined) {
        if (typeof row.code !== 'string' || row.code.length < 1 || row.code.length > 50) {
          throw fail('bad_input', `adjustments[${index}].code must be 1 to 50 characters`);
        }
        code = row.code;
      }
      parsed.push({ kind, label, amount: '0', rule, code });
    }

    const existing = await adjustmentsFor(ctx, cartId);
    for (const row of existing) {
      if (String(row.source) !== source) continue;
      await ctx.sdk.data.delete({ table: 'cart_adjustments', id: String(row.id) });
    }
    const inserted: Row[] = [];
    for (const row of parsed) {
      inserted.push(
        (await ctx.sdk.data.insert({
          table: 'cart_adjustments',
          row: {
            cart_id: cartId,
            source,
            kind: row.kind,
            label: row.label,
            amount: row.amount,
            rule: row.rule,
            code: row.code,
          },
        })) as Row,
      );
    }
    await touchCart(ctx, cartId);
    const cart = await loadCart(ctx, cartId);
    await announceCart(ctx, cart, 'adjustments');
    return { cart_id: cartId, source, adjustments: inserted };
  },

  /** Service: what an abandoned-cart plugin needs and the event omits. */
  async getCartContact(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    onlyKeys(body, ['cart_id'], 'input');
    const cart = await loadCart(ctx, textOf(body.cart_id, 'cart_id'));
    const lines = await linesFor(ctx, String(cart.id));
    return {
      cart_id: String(cart.id),
      email: typeof cart.email === 'string' ? cart.email : null,
      customer_id: typeof cart.customer_id === 'string' ? cart.customer_id : null,
      currency: String(cart.currency),
      line_count: lines.length,
      last_touched_at: typeof cart.last_touched_at === 'string' ? cart.last_touched_at : null,
    };
  },

  /** Service: the customer-accounts plugin pushes a customer's full group list here. */
  async setCustomerGroups(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    onlyKeys(body, ['customer_id', 'group_ids'], 'input');
    const customerId = textOf(body.customer_id, 'customer_id');
    const groupIds = parseGroupIds(body.group_ids);
    await writeGroupIds(ctx, customerId, groupIds);
    return { customer_id: customerId, group_ids: groupIds };
  },

  async authorizeCart(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    onlyKeys(body, ['cart_id', 'token'], 'input');
    const cart = await requireCartToken(
      { headers: { 'x-cart-token': typeof body.token === 'string' ? body.token : '' } },
      ctx,
      textOf(body.cart_id, 'cart_id'),
    );
    return { cart_id: cart.id, currency: cart.currency, customer_id: cart.customer_id ?? null };
  },

  async mergeCart(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    onlyKeys(body, ['guest_cart_id', 'customer_id', 'customer_cart_id', 'guest_cart_token'], 'input');
    const guestId = textOf(body.guest_cart_id, 'guest_cart_id');
    const customerId = textOf(body.customer_id, 'customer_id');
    const customerCartId =
      body.customer_cart_id === undefined || body.customer_cart_id === null
        ? null
        : textOf(body.customer_cart_id, 'customer_cart_id');
    const guest = await requireCartToken(
      { headers: { 'x-cart-token': typeof body.guest_cart_token === 'string' ? body.guest_cart_token : '' } },
      ctx,
      guestId,
    );

    if (typeof guest.merged_into === 'string') {
      const earlier = await loadCart(ctx, guest.merged_into);
      if (earlier.customer_id === customerId) return { cart_id: guest.merged_into, merged_count: 0 };
      throw fail('forbidden', 'the guest cart belongs to another customer');
    }
    if (typeof guest.customer_id === 'string' && guest.customer_id !== customerId) {
      throw fail('forbidden', 'the guest cart belongs to another customer');
    }
    if (guest.customer_id === customerId) return { cart_id: guestId, merged_count: 0 };

    let target: Row;
    if (customerCartId !== null) {
      target = await loadCart(ctx, customerCartId);
      if (String(target.customer_id) !== customerId || target.id === guestId) {
        throw fail('forbidden', 'the customer cart belongs to another customer');
      }
    } else {
      target = (await ctx.sdk.data.insert({
        table: 'carts',
        row: {
          currency: guest.currency,
          country: guest.country,
          region: guest.region ?? null,
          email: guest.email ?? null,
          shipping_address: guest.shipping_address ?? null,
          billing_address: guest.billing_address ?? null,
          shipping_option_id: guest.shipping_option_id ?? null,
          shipping_provider: guest.shipping_provider ?? null,
          customer_id: customerId,
          token_hash: guest.token_hash ?? null,
          merged_into: null,
          last_touched_at: new Date().toISOString(),
        },
      })) as Row;
    }
    if (String(target.currency) !== String(guest.currency)) {
      throw fail('conflict', 'carts use different currencies', { reason: 'currency_mismatch' });
    }
    const targetId = String(target.id);

    let mergedCount = 0;
    let targetLineCount = (await linesFor(ctx, targetId)).length;
    for (const line of await linesFor(ctx, guestId)) {
      const variantId = String(line.variant_id);
      const found = await ctx.sdk.data.list({
        table: 'cart_lines',
        where: { cart_id: targetId, variant_id: variantId },
        limit: 1,
      });
      const existing = found.items[0] as Row | undefined;
      if (!existing && targetLineCount >= MAX_LINES) continue;
      const write = existing
        ? {
            op: 'update' as const,
            table: 'cart_lines',
            id: String(existing.id),
            patch: { quantity: Math.min(MAX_QUANTITY, Number(existing.quantity) + Number(line.quantity)) },
            expected_version: existing.version,
          }
        : {
            op: 'insert' as const,
            table: 'cart_lines',
            row: { cart_id: targetId, variant_id: variantId, quantity: Number(line.quantity) },
          };
      await ctx.sdk.data.batch({
        operations: [write, { op: 'delete', table: 'cart_lines', id: String(line.id) }],
      });
      if (!existing) targetLineCount += 1;
      mergedCount += 1;
    }

    if ((target.email === null || target.email === undefined) && typeof guest.email === 'string') {
      const fresh = await loadCart(ctx, targetId);
      await ctx.sdk.data.update({
        table: 'carts',
        id: targetId,
        patch: { email: guest.email },
        expected_version: fresh.version,
      });
    }
    const latestGuest = await loadCart(ctx, guestId);
    await ctx.sdk.data.update({
      table: 'carts',
      id: guestId,
      patch: { merged_into: targetId },
      expected_version: latestGuest.version,
    });
    await touchCart(ctx, targetId);
    await touchCart(ctx, guestId);
    const customerCart = await loadCart(ctx, targetId);
    await announceCart(ctx, customerCart, 'merged');
    return { cart_id: targetId, merged_count: mergedCount };
  },

  async createStoreCart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['currency', 'country', 'region'], 'body');
    const currency = currencyOf(body.currency);
    const country = textOf(body.country, 'country').toUpperCase();
    let region: string | null = null;
    if (body.region !== undefined && body.region !== null) {
      const value = textOf(body.region, 'region').toUpperCase();
      if (!/^[A-Z0-9-]{1,10}$/.test(value)) {
        throw fail('bad_input', 'region must be an ISO 3166-2 style code in capitals');
      }
      region = value;
    }

    let token: string | null = null;
    let tokenHash: string | null = null;
    if (CART_NEEDS_TOKEN) {
      token = await ctx.sdk.crypto.random_bytes({ length: 32 });
      tokenHash = await hashCartToken(ctx, token);
    }

    const created = (await ctx.sdk.data.insert({
      table: 'carts',
      row: {
        currency,
        country,
        region,
        shipping_option_id: null,
        shipping_provider: null,
        email: null,
        shipping_address: null,
        billing_address: null,
        customer_id: null,
        token_hash: tokenHash,
        last_touched_at: new Date().toISOString(),
      },
    })) as Row;
    await announceCart(ctx, created, 'created');

    const view = await storeCartView(ctx, String(created.id));
    return {
      status: 201,
      headers: token === null ? {} : { 'x-cart-token': token },
      body: view,
    };
  },

  async getStoreCart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    await requireCartToken(request, ctx, cartId);
    return { status: 200, body: await storeCartView(ctx, cartId) };
  },

  async putStoreLine(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const cartId = textOf(params.id, 'id');
    await requireCartToken(request, ctx, cartId);
    await handlers.putLine(request, ctx);
    return { status: 200, body: await storeCartView(ctx, cartId) };
  },

  async deleteStoreLine(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const cartId = textOf(params.id, 'id');
    await requireCartToken(request, ctx, cartId);
    await handlers.deleteLine(request, ctx);
    return { status: 200, body: await storeCartView(ctx, cartId) };
  },

  async putStoreAddresses(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    await requireCartToken(request, ctx, cartId);
    await handlers.putAddresses(request, ctx);
    return { status: 200, body: await storeCartView(ctx, cartId) };
  },

  async putStoreShipping(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    await requireCartToken(request, ctx, cartId);
    await handlers.putShipping(request, ctx);
    return { status: 200, body: await storeCartView(ctx, cartId) };
  },

  async listStoreShippingOptions(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await requireCartToken(request, ctx, cartId);
    const rates = await listShippingRates(
      ctx,
      cart,
      'shipping-manual',
      await parcelsFor(ctx, cart),
      shippingDestination(cart),
    );
    return {
      status: 200,
      body: {
        options: rates.map((rate) => ({
          rate_id: rate.rate_id,
          amount: rate.amount,
          currency: rate.currency,
          label: rate.label ?? null,
        })),
      },
    };
  },

  /**
   * Deletes anonymous carts untouched for longer than the retention setting. Children go
   * first so a crash leaves a cart the next run finishes. Carts with no stamp never match.
   */
  async onHousekeepingRun(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const raw = Number(await ctx.sdk.settings.get('anonymous_cart_days'));
    const days = Number.isInteger(raw) && raw >= 1 && raw <= 3650 ? raw : 30;
    const now = Number.isNaN(Date.parse(String(body.at))) ? new Date() : new Date(String(body.at));
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
    let deleted = 0;
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const listed = await ctx.sdk.data.list({
        table: 'carts',
        where: { last_touched_at: { lt: cutoff } },
        order_by: { column: 'last_touched_at', direction: 'asc' },
        limit: 100,
        ...(cursor === null ? {} : { cursor }),
      });
      const anonymous = (listed.items as Row[]).filter(
        (row) => row.customer_id === null || row.customer_id === undefined,
      );
      for (const cart of anonymous) {
        const cartId = String(cart.id);
        for (const line of await linesFor(ctx, cartId)) await deleteIfPresent(ctx, 'cart_lines', String(line.id));
        for (const row of await adjustmentsFor(ctx, cartId)) {
          await deleteIfPresent(ctx, 'cart_adjustments', String(row.id));
        }
        if (await deleteIfPresent(ctx, 'carts', cartId, cart.version)) deleted += 1;
      }
      cursor = typeof listed.next_cursor === 'string' ? listed.next_cursor : null;
      if (cursor === null) break;
    }
    return { deleted };
  },
};
