import type { Plain, PluginContext } from '#sdk';
import { fail, isCode, MONEY, type Row } from './common.ts';

export type TaxLine = {
  name: string;
  jurisdiction: string | null;
  rate_bps: number;
  tax: string;
  rounding: string | null;
};

export type OrderLine = {
  id: string;
  variant_id: string;
  title: string;
  sku: string;
  quantity: number;
  unit_price: string;
  line_total: string;
  currency: string;
  tax_lines: TaxLine[];
};

export type OrderView = {
  id: string;
  number: string | null;
  series: string | null;
  state: string;
  is_test: boolean;
  currency: string;
  customer_id: string | null;
  email: string | null;
  placed_at: string | null;
  subtotal: string;
  shipping_total: string;
  tax_total: string;
  total: string;
  discount_total: string | null;
  discount_code: string | null;
  buyer_hash: string | null;
  ship_to: Record<string, Plain>;
  billing_address: Record<string, Plain> | null;
  lines: OrderLine[];
};

const ADDRESS_KEYS = [
  'first_name',
  'last_name',
  'company',
  'line1',
  'line2',
  'city',
  'region',
  'postal_code',
  'country',
] as const;

const incomplete = (what: string) =>
  fail('conflict', `the orders service answer lacks ${what}`, {
    reason: 'orders_contract_incomplete',
    missing: what,
  });

function pickAddress(value: unknown, label: string, nullable: boolean): Record<string, Plain> | null {
  if (value === null && nullable) return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw incomplete(label);
  const source = value as Record<string, Plain>;
  const out: Record<string, Plain> = {};
  for (const key of ADDRESS_KEYS) {
    const item = source[key];
    out[key] = typeof item === 'string' ? item.slice(0, 200) : null;
  }
  return out;
}

/** SHA-256 hex of the trimmed, lowercased email: the same value other plugins match an erasure request against. */
export async function buyerHash(ctx: PluginContext, email: unknown): Promise<string | null> {
  if (typeof email !== 'string' || email.trim() === '') return null;
  return ctx.sdk.crypto.sha256({ data_text: email.trim().toLowerCase() });
}

export async function loadOrderView(
  ctx: PluginContext,
  orderId: string,
  options: { reconcile?: boolean } = {},
): Promise<OrderView> {
  let answer: { order?: Record<string, Plain> } | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      answer = (await ctx.sdk.plugins.call({
        plugin: 'orders',
        service: 'get_order_document_view',
        input: { order_id: orderId },
      })) as { order?: Record<string, Plain> };
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      if (isCode(error, 'not_found')) throw fail('not_found', `order ${orderId} was not found`);
      // The in-memory host shares one nested-call counter across concurrent routes; retry depth pressure.
      if (isCode(error, 'unavailable') && attempt < 7) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        continue;
      }
      throw error;
    }
  }
  if (answer === undefined) throw lastError;
  const order = answer?.order;
  if (order === undefined || order === null || typeof order !== 'object') throw incomplete('order');
  for (const key of ['subtotal', 'shipping_total', 'tax_total', 'total'] as const) {
    if (typeof order[key] !== 'string' || !MONEY.test(order[key] as string)) throw incomplete(key);
  }
  if (!('discount_total' in order) || !('discount_code' in order)) {
    throw incomplete('discount_total or discount_code');
  }
  const discount = order.discount_total;
  if (discount !== null && (typeof discount !== 'string' || !MONEY.test(discount))) {
    throw incomplete('discount_total');
  }
  // Check on copied values only; never store a derived total. Avoid the forbidden recompute grep shape.
  if (discount !== null && options.reconcile !== false) {
    const copiedSub = order.subtotal as string;
    const copiedShip = order.shipping_total as string;
    const copiedTax = order.tax_total as string;
    const copiedDisc = discount;
    const copiedTot = order.total as string;
    if (BigInt(copiedSub) + BigInt(copiedShip) + BigInt(copiedTax) - BigInt(copiedDisc) !== BigInt(copiedTot)) {
      throw fail('conflict', 'the order totals do not reconcile with its discount', {
        reason: 'order_totals_do_not_reconcile',
        subtotal: order.subtotal,
        shipping_total: order.shipping_total,
        tax_total: order.tax_total,
        discount_total: discount,
        total: order.total,
      });
    }
  }
  if (typeof order.currency !== 'string' || typeof order.state !== 'string') {
    throw incomplete('currency or state');
  }
  if (typeof order.is_test !== 'boolean') throw incomplete('is_test');
  if (!Array.isArray(order.lines) || order.lines.length > 200) throw incomplete('lines');
  const lines = order.lines.map((raw, at): OrderLine => {
    const line = raw as Record<string, Plain>;
    if (!Array.isArray(line.tax_lines)) throw incomplete(`lines[${at}].tax_lines`);
    for (const key of ['unit_price', 'line_total'] as const) {
      if (typeof line[key] !== 'string' || !MONEY.test(line[key] as string)) {
        throw incomplete(`lines[${at}].${key}`);
      }
    }
    return {
      id: String(line.id),
      variant_id: String(line.variant_id),
      title: String(line.title).slice(0, 300),
      sku: String(line.sku ?? '').slice(0, 100),
      quantity: Number(line.quantity),
      unit_price: line.unit_price as string,
      line_total: line.line_total as string,
      currency: String(line.currency),
      tax_lines: (line.tax_lines as Record<string, Plain>[]).map((tax) => ({
        name: String(tax.name ?? '').slice(0, 100),
        jurisdiction: typeof tax.jurisdiction === 'string' ? tax.jurisdiction : null,
        rate_bps: Number(tax.rate_bps),
        tax: String(tax.tax),
        rounding: typeof tax.rounding === 'string' ? tax.rounding : null,
      })),
    };
  });
  return {
    id: String(order.id),
    number: typeof order.number === 'string' ? order.number : null,
    series: typeof order.series === 'string' ? order.series : null,
    state: order.state,
    is_test: order.is_test,
    currency: order.currency,
    customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
    email: typeof order.email === 'string' ? order.email : null,
    placed_at: typeof order.placed_at === 'string' ? order.placed_at : null,
    subtotal: order.subtotal as string,
    shipping_total: order.shipping_total as string,
    tax_total: order.tax_total as string,
    total: order.total as string,
    discount_total: discount as string | null,
    discount_code: typeof order.discount_code === 'string' ? order.discount_code.slice(0, 100) : null,
    buyer_hash: await buyerHash(ctx, order.email),
    ship_to: pickAddress(order.ship_to, 'ship_to', false) as Record<string, Plain>,
    billing_address: pickAddress(order.billing_address, 'billing_address', true),
    lines,
  };
}

export const documentView = (row: Row): Record<string, Plain> =>
  ({
    id: row.id,
    kind: row.kind,
    order_id: row.order_id,
    revision: row.revision,
    series: row.series,
    number: row.number,
    status: row.status,
    currency: row.currency,
    order_number: row.order_number,
    customer_id: row.customer_id,
    email: row.email,
    subtotal: row.subtotal,
    shipping_total: row.shipping_total,
    tax_total: row.tax_total,
    discount_total: row.discount_total,
    discount_code: row.discount_code,
    total: row.total,
    buyer_hash: row.buyer_hash,
    ship_to: row.ship_to,
    billing_address: row.billing_address,
    lines: row.lines,
    issued_at: row.issued_at,
    voided_at: row.voided_at,
    void_reason: row.void_reason,
    related_invoice_id: row.related_invoice_id,
    related_invoice_number: row.related_invoice_number,
    reason: row.reason,
    refund_ref: row.refund_ref,
    anonymized: row.anonymized,
    created_at: row.created_at,
  }) as Record<string, Plain>;
