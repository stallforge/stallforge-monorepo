import type { Plain, PluginContext, PluginModule } from '#sdk';
import { exponentFor, parseMinor } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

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

function minorSum(values: string[]): string {
  let total = 0n;
  for (const value of values) total += parseMinor(value, 'amount');
  return String(total);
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
    onlyKeys(body, ['currency', 'country'], 'body');
    const currency = currencyOf(body.currency);
    const country = textOf(body.country, 'country').toUpperCase();
    const created = (await ctx.sdk.data.insert({
      table: 'carts',
      row: {
        currency,
        country,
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
    const updated = (await ctx.sdk.data.update({
      table: 'carts',
      id: cartId,
      patch: {
        shipping_option_id: optionId,
        shipping_provider: 'shipping-manual',
      },
      expected_version: cart.version,
    })) as Row;
    return { status: 200, body: updated };
  },

  async snapshot(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const cartId = textOf(body.cart_id, 'cart_id');
    const cart = await loadCart(ctx, cartId);
    const currency = String(cart.currency);
    const country = String(cart.country);
    const lines = await linesFor(ctx, cartId);
    if (lines.length === 0) throw fail('bad_input', 'a cart with no lines cannot be snapshotted');

    const lineInputs = lines.map((line) => ({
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
    })) as { lines?: Array<{ variant_id: string; quantity: number; unit_price: string }> };
    const priceByVariant = new Map((priced.lines ?? []).map((line) => [line.variant_id, line]));

    type SnapLine = {
      line_id: string;
      variant_id: string;
      title: string;
      sku: string;
      quantity: number;
      unit_price: string;
      line_total: string;
      tax_class: string;
      tax_lines: Plain[];
    };
    const snapLines: SnapLine[] = [];
    const taxInputLines: Plain[] = [];
    for (const [index, line] of lineInputs.entries()) {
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
      const lineTotal = minorProduct(String(price.unit_price), line.quantity);
      const lineId = `l${index + 1}`;
      snapLines.push({
        line_id: lineId,
        variant_id: line.variant_id,
        title: String(variant.product_title ?? ''),
        sku: String(variant.sku ?? ''),
        quantity: line.quantity,
        unit_price: String(price.unit_price),
        line_total: lineTotal,
        tax_class: String(variant.tax_class ?? 'standard'),
        tax_lines: [],
      });
      taxInputLines.push({
        line_id: lineId,
        amount: lineTotal,
        tax_class: String(variant.tax_class ?? 'standard'),
        quantity: line.quantity,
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
      const rates = (await ctx.sdk.slots.call({
        slot: 'fulfillment',
        handler: 'listRates',
        provider,
        input: {
          order_id: cartId,
          destination: { country },
          parcels: [{ weight_grams: 500 }],
        },
      })) as { rates?: Array<{ rate_id: string; amount: string; currency: string }> };
      const match = (rates.rates ?? []).find((rate) => rate.rate_id === optionId);
      if (!match) throw fail('not_found', `shipping option ${optionId} was not found`, { option_id: optionId });
      shipping = String(match.amount);
    }

    const shipTo = { country };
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
      lines?: Array<{ line_id: string; tax: string; rate_bps: number; name: string; jurisdiction?: string | null }>;
      shipping_tax?: string;
      total_tax?: string;
    };

    const taxByLine = new Map((tax.lines ?? []).map((entry) => [entry.line_id, entry]));
    for (const line of snapLines) {
      const taxed = taxByLine.get(String(line.line_id));
      line.tax_lines = taxed
        ? [
            {
              tax: String(taxed.tax),
              rate_bps: taxed.rate_bps,
              name: taxed.name,
              jurisdiction: taxed.jurisdiction ?? null,
            },
          ]
        : [];
    }

    const subtotal = minorSum(snapLines.map((line) => String(line.line_total)));
    const taxTotal = String(tax.total_tax ?? '0');
    const total = minorSum([subtotal, shipping, taxTotal]);

    return {
      cart_id: cartId,
      currency,
      country,
      ship_to: shipTo,
      shipping_option_id: optionId,
      shipping_provider: provider,
      lines: snapLines,
      subtotal,
      shipping,
      tax: taxTotal,
      shipping_tax: String(tax.shipping_tax ?? '0'),
      total,
    };
  },
};
