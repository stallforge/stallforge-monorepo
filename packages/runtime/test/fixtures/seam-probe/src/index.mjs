// Test-only fixture: composes catalog, pricing, inventory, tax, shipping and payment through the host.
const fail = (code, message) => Object.assign(new Error(message), { code });

function asRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

function textOf(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function positiveInt(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw fail('bad_input', `${label} must be a positive integer`);
  }
  return value;
}

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async run(request, ctx) {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    // Client-supplied unit_price is ignored; pricing comes only from the price table (T-5-10).
    const currency = textOf(body.currency ?? 'USD', 'currency').toUpperCase();
    const country = textOf(body.country ?? 'US', 'country').toUpperCase();
    const attemptId = textOf(body.attempt_id, 'attempt_id');
    const rawLines = body.lines;
    if (!Array.isArray(rawLines) || rawLines.length === 0) throw fail('bad_input', 'lines must be a non-empty array');
    const lines = rawLines.map((item, index) => {
      const row = asRecord(item);
      if (row === null) throw fail('bad_input', `lines[${index}] must be an object`);
      return {
        variant_id: textOf(row.variant_id, `lines[${index}].variant_id`),
        quantity: positiveInt(row.quantity, `lines[${index}].quantity`),
      };
    });
    const ids = lines.map((line) => line.variant_id);

    const variants = await ctx.sdk.plugins.call({
      plugin: 'catalog',
      service: 'get_variants',
      input: { ids },
    });

    const priced = await ctx.sdk.plugins.call({
      plugin: 'pricing',
      service: 'price_lines',
      input: { currency, lines },
    });

    const reserved = await ctx.sdk.plugins.call({
      plugin: 'inventory',
      service: 'reserve',
      input: {
        attempt_id: attemptId,
        lines,
        hold_seconds: 60,
      },
    });

    const taxLines = (priced.lines ?? []).map((line, index) => ({
      line_id: `l${index + 1}`,
      amount: String(BigInt(String(line.unit_price)) * BigInt(line.quantity)),
      quantity: line.quantity,
    }));
    const tax = await ctx.sdk.slots.call({
      slot: 'tax',
      handler: 'calculate',
      input: {
        currency,
        ship_to: { country },
        lines: taxLines,
      },
    });

    const rates = await ctx.sdk.slots.call({
      slot: 'fulfillment',
      handler: 'listRates',
      provider: 'shipping-manual',
      input: {
        order_id: String(body.order_id ?? 'probe-order'),
        destination: { country },
        parcels: [{ weight_grams: 500 }],
      },
    });

    let amount = 0n;
    for (const line of priced.lines ?? []) {
      amount += BigInt(String(line.unit_price)) * BigInt(line.quantity);
    }
    const session = await ctx.sdk.slots.call({
      slot: 'payment',
      handler: 'createSession',
      provider: 'payment-manual',
      input: {
        order_id: String(body.order_id ?? 'probe-order'),
        amount: String(amount),
        currency,
        capture_method: 'automatic',
      },
    });
    const authorized = await ctx.sdk.slots.call({
      slot: 'payment',
      handler: 'authorize',
      provider: 'payment-manual',
      input: {
        session_id: session.session_id,
        token: 'probe-token',
      },
    });

    return {
      status: 200,
      body: {
        variants,
        priced,
        reserved,
        tax,
        rates,
        payment: { session, authorized },
      },
    };
  },
};
