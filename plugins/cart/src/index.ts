import type { Plain, PluginContext, PluginModule } from '#sdk';
import { exponentFor, parseMinor, roundDiv } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const BP = 10000n;

export type PricedLine = {
  line_id: string;
  unit_price: string;
  quantity: number;
  includes_tax: boolean;
  tax_class: string | null;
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
    let net = gross;
    let tax: bigint;
    let taxLine: TaxLine;
    if (line.includes_tax) {
      const split = splitInclusive(gross, answer.rate_bps);
      net = split.net;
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

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw fail('bad_input', `${label} must be a positive integer`);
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

function minorProduct(unitPrice: string, quantity: number): string {
  return String(parseMinor(unitPrice, 'unit_price') * BigInt(quantity));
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

async function listShippingRates(
  ctx: PluginContext,
  cart: Row,
  provider: string,
): Promise<Array<{ rate_id: string; amount: string; currency: string; label?: string }>> {
  const country = String(cart.country);
  const region = cart.region === null || cart.region === undefined || cart.region === '' ? null : String(cart.region);
  const destination: Plain = region === null ? { country } : { country, region };
  const rates = (await ctx.sdk.slots.call({
    slot: 'fulfillment',
    handler: 'listRates',
    provider,
    input: {
      order_id: String(cart.id),
      destination,
      parcels: [{ weight_grams: 500 }],
    },
  })) as { rates?: Array<{ rate_id: string; amount: string; currency: string; label?: string }> };
  return rates.rates ?? [];
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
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
      },
    })) as Row;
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
    await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['variant_id', 'quantity'], 'body');
    const variantId = textOf(body.variant_id, 'variant_id');
    const quantity = positiveInt(body.quantity, 'quantity');

    const existing = await ctx.sdk.data.list({
      table: 'cart_lines',
      where: { cart_id: cartId, variant_id: variantId },
      limit: 1,
    });
    const prior = existing.items[0] as Row | undefined;
    if (prior) {
      const updated = (await ctx.sdk.data.update({
        table: 'cart_lines',
        id: String(prior.id),
        patch: { quantity: Number(prior.quantity) + quantity },
        expected_version: prior.version,
      })) as Row;
      return { status: 200, body: updated };
    }

    const created = (await ctx.sdk.data.insert({
      table: 'cart_lines',
      row: { cart_id: cartId, variant_id: variantId, quantity },
    })) as Row;
    return { status: 201, body: created };
  },

  async putShipping(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const cartId = textOf(request?.params && (request.params as Record<string, Plain>).id, 'id');
    const cart = await loadCart(ctx, cartId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['option_id'], 'body');
    const optionId = textOf(body.option_id, 'option_id');
    const provider = 'shipping-manual';
    const rates = await listShippingRates(ctx, cart, provider);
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
    return { status: 200, body: updated };
  },

  async subtotal(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const cartId = textOf(body.cart_id, 'cart_id');
    const cart = await loadCart(ctx, cartId);
    const priced = await pricedLines(ctx, cart);
    return { subtotal: priced.subtotal, currency: priced.currency };
  },

  async snapshot(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const cartId = textOf(body.cart_id, 'cart_id');
    const cart = await loadCart(ctx, cartId);
    const currency = String(cart.currency);
    const country = String(cart.country);
    const region = cart.region === null || cart.region === undefined || cart.region === '' ? null : String(cart.region);
    const priced = await pricedLines(ctx, cart);
    if (priced.lines.length === 0) throw fail('bad_input', 'a cart with no lines cannot be snapshotted');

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
    const taxInputLines: Plain[] = [];
    const pricedForTax: PricedLine[] = [];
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
    if (optionId !== null) {
      const rates = await listShippingRates(ctx, cart, provider);
      const match = rates.find((rate) => rate.rate_id === optionId);
      if (!match) throw fail('not_found', `shipping option ${optionId} was not found`, { option_id: optionId });
      shipping = String(match.amount);
    }

    const shipTo: Plain = region === null ? { country } : { country, region };
    const tax = (await ctx.sdk.slots.call({
      slot: 'tax',
      handler: 'calculate',
      input: {
        currency,
        ship_to: shipTo,
        lines: taxInputLines,
        shipping,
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
      optionId === null ? null : { amount: shipping, tax: String(tax.shipping_tax ?? '0') },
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

    return {
      cart_id: cartId,
      currency,
      country,
      ship_to: shipTo,
      shipping_option_id: optionId,
      shipping_provider: provider,
      lines: snapLines,
      subtotal: applied.subtotal,
      shipping: applied.shipping,
      tax: applied.tax_total,
      shipping_tax: applied.shipping_tax,
      total: applied.total,
    };
  },
};
