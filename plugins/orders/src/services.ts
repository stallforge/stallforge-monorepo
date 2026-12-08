import type { Plain } from '#sdk';
import { emailHashOf, normalizeEmail } from './email.ts';
import { type LedgerRow, tenderOf, totalsOf } from './ledger.ts';
import { type CaptureResult, captureOnFulfillment, holdIdFor, refundOrder, tenderFor } from './payments.ts';
import {
  applyOrderChange,
  type Dimension,
  fail,
  listAll,
  type OrdersSdk,
  type Row,
  STATE_COLUMN,
  transitionOrder,
  withFreshOrder,
} from './transitions.ts';
import { codeOf, text } from './types.ts';

const STATE_NAME_RE = /^[a-z][a-z0-9_]{0,40}$/;

const NOTIFY_ADDRESS_KEYS = [
  'first_name',
  'last_name',
  'line1',
  'line2',
  'city',
  'region',
  'postal_code',
  'country',
] as const;

const DOCUMENT_ADDRESS_KEYS = [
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

function bodyOf(input: unknown, allowed: string[]): Record<string, Plain> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fail('bad_input', 'input must be an object');
  }
  const obj = input as Record<string, Plain>;
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw fail('bad_input', `input must not include ${key}`);
  }
  return obj;
}

function requiredText(body: Record<string, Plain>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalId(body: Record<string, Plain>, key: string): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalReason(body: Record<string, Plain>, key = 'reason'): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 500) {
    throw fail('bad_input', `${key} must be text up to 500 characters`);
  }
  return value;
}

function validStateName(body: Record<string, Plain>, key = 'to'): string {
  const value = requiredText(body, key);
  if (!STATE_NAME_RE.test(value)) {
    throw fail('bad_input', `${key} is not a state name`);
  }
  return value;
}

const EMAIL_RE = /^[^@]+@[^@]+$/;

function validEmail(value: unknown, key = 'email'): string {
  const normalized = normalizeEmail(requiredText({ [key]: value as Plain }, key));
  if (normalized.length < 3 || normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw fail('bad_input', `${key} must be a valid email`);
  }
  return normalized;
}

const money = (value: unknown): string => String(value ?? 0);

function pickObjectKeys(value: unknown, keys: readonly string[]): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, Plain>;
  const out: Record<string, Plain> = {};
  for (const key of keys) {
    if (key in source) out[key] = source[key];
  }
  return out;
}

async function loadOrder(sdk: OrdersSdk, orderId: string): Promise<Row | null> {
  return sdk.data.get({ table: 'orders', id: orderId }).catch((error: unknown) => {
    if (codeOf(error) === 'not_found') return null;
    throw error;
  });
}

async function requireOrder(sdk: OrdersSdk, orderId: string): Promise<Row> {
  const order = await loadOrder(sdk, orderId);
  if (order === null) throw fail('not_found', 'order not found');
  return order;
}

function summaryOf(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    number: typeof row.number === 'string' ? row.number : null,
    state: text(row, 'state'),
    payment_state: text(row, 'payment_state'),
    fulfillment_state: text(row, 'fulfillment_state'),
    currency: text(row, 'currency'),
    subtotal: money(row.subtotal),
    shipping_total: money(row.shipping_total),
    tax_total: money(row.tax_total),
    // A legacy row created before discount columns existed has null, which reads as 0.
    discount_total: money(row.discount_total),
    discount_code: typeof row.discount_code === 'string' ? row.discount_code : null,
    total: money(row.total),
    placed_at: typeof row.placed_at === 'string' ? row.placed_at : null,
  };
}

export async function listByCustomer(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['customer_id', 'limit', 'cursor']);
  const customerId = requiredText(body, 'customer_id');
  let limit = 20;
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 50) {
      throw fail('bad_input', 'limit must be 1 to 50');
    }
    limit = body.limit;
  }
  let cursor: string | null = null;
  if (body.cursor !== undefined && body.cursor !== null) {
    if (typeof body.cursor !== 'string' || body.cursor === '') {
      throw fail('bad_input', 'cursor must be a non-empty string');
    }
    cursor = body.cursor;
  }
  const page = await sdk.data.list({
    table: 'orders',
    where: { customer_id: customerId },
    order_by: { column: 'id', direction: 'desc' },
    limit,
    cursor,
  });
  return {
    items: page.items.filter((row) => text(row, 'state') !== 'draft').map(summaryOf),
    next_cursor: page.next_cursor,
  };
}

const EMAIL_HASH_RE = /^[0-9a-f]{64}$/;

export async function listByEmailHash(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['email_hash', 'limit', 'cursor']);
  const emailHash = requiredText(body, 'email_hash');
  if (!EMAIL_HASH_RE.test(emailHash)) {
    throw fail('bad_input', 'email_hash must be 64 lowercase hex characters');
  }
  let limit = 20;
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 50) {
      throw fail('bad_input', 'limit must be 1 to 50');
    }
    limit = body.limit;
  }
  let cursor: string | null = null;
  if (body.cursor !== undefined && body.cursor !== null) {
    if (typeof body.cursor !== 'string' || body.cursor === '') {
      throw fail('bad_input', 'cursor must be a non-empty string');
    }
    cursor = body.cursor;
  }
  const page = await sdk.data.list({
    table: 'orders',
    where: { email_hash: emailHash },
    order_by: { column: 'id', direction: 'desc' },
    limit,
    cursor,
  });
  return {
    items: page.items.filter((row) => text(row, 'state') !== 'draft').map(summaryOf),
    next_cursor: page.next_cursor,
  };
}

export async function getOrderForCustomer(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['customer_id', 'order_id']);
  const customerId = requiredText(body, 'customer_id');
  const orderId = requiredText(body, 'order_id');
  const order = await loadOrder(sdk, orderId);
  // Return the same error for missing, draft and foreign orders so ids cannot be probed.
  if (order === null || text(order, 'state') === 'draft' || order.customer_id !== customerId) {
    throw fail('not_found', 'order not found');
  }
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
  return {
    order: {
      ...summaryOf(order),
      email: typeof order.email === 'string' ? order.email : null,
      ship_to: (order.ship_to ?? null) as Plain,
      billing_address: (order.billing_address ?? null) as Plain,
      lines: lines.map((line) => ({
        title: text(line, 'title'),
        sku: text(line, 'sku'),
        unit_price: money(line.unit_price),
        quantity: Number(line.quantity),
        line_total: money(line.line_total),
        currency: text(line, 'currency'),
      })),
    },
  };
}

export async function getOrderForStaff(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const orderId = requiredText(bodyOf(input, ['order_id']), 'order_id');
  const order = await requireOrder(sdk, orderId);
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
  return {
    order: {
      id: order.id,
      number: typeof order.number === 'string' ? order.number : null,
      state: text(order, 'state'),
      payment_state: text(order, 'payment_state'),
      fulfillment_state: text(order, 'fulfillment_state'),
      currency: text(order, 'currency'),
      customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
      lines: lines.map((line) => ({
        id: line.id,
        variant_id: text(line, 'variant_id'),
        sku: text(line, 'sku'),
        title: text(line, 'title'),
        quantity: Number(line.quantity),
      })),
    },
  };
}

export async function listOrderChanges(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'limit', 'cursor']);
  const orderId = requiredText(body, 'order_id');
  let limit = 50;
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 200) {
      throw fail('bad_input', 'limit must be 1 to 200');
    }
    limit = body.limit;
  }
  let cursor: string | null = null;
  if (body.cursor !== undefined && body.cursor !== null) {
    if (typeof body.cursor !== 'string' || body.cursor === '') {
      throw fail('bad_input', 'cursor must be a non-empty string');
    }
    cursor = body.cursor;
  }
  await requireOrder(sdk, orderId);
  const page = await sdk.data.list({
    table: 'order_changes',
    where: { order_id: orderId },
    order_by: { column: 'seq', direction: 'asc' },
    limit,
    cursor,
  });
  return {
    items: page.items
      .filter((row) => row.kind !== 'contact_index')
      .map((row) => ({
        id: row.id,
        seq: Number(row.seq),
        kind: text(row, 'kind'),
        summary: (row.summary ?? {}) as Plain,
        actor: text(row, 'actor'),
        at: text(row, 'at'),
        created_at: typeof row.created_at === 'string' ? row.created_at : null,
      })),
    next_cursor: page.next_cursor,
  };
}

export async function getOrderNotificationView(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const orderId = requiredText(bodyOf(input, ['order_id']), 'order_id');
  const order = await requireOrder(sdk, orderId);
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
  return {
    order: {
      id: order.id,
      number: typeof order.number === 'string' ? order.number : null,
      email: typeof order.email === 'string' ? order.email : null,
      customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
      currency: text(order, 'currency'),
      subtotal: money(order.subtotal),
      shipping_total: money(order.shipping_total),
      tax_total: money(order.tax_total),
      total: money(order.total),
      placed_at: typeof order.placed_at === 'string' ? order.placed_at : null,
      ship_to: pickObjectKeys(order.ship_to, NOTIFY_ADDRESS_KEYS),
      lines: lines.map((line) => ({
        title: text(line, 'title'),
        sku: text(line, 'sku'),
        quantity: Number(line.quantity),
        unit_price: money(line.unit_price),
        line_total: money(line.line_total),
      })),
    },
  };
}

export async function getOrderDocumentView(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const orderId = requiredText(bodyOf(input, ['order_id']), 'order_id');
  const order = await requireOrder(sdk, orderId);
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
  return {
    order: {
      id: order.id,
      number: typeof order.number === 'string' ? order.number : null,
      series: typeof order.series === 'string' ? order.series : null,
      state: text(order, 'state'),
      payment_state: text(order, 'payment_state'),
      fulfillment_state: text(order, 'fulfillment_state'),
      is_test: order.is_test === true,
      currency: text(order, 'currency'),
      customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
      email: typeof order.email === 'string' ? order.email : null,
      placed_at: typeof order.placed_at === 'string' ? order.placed_at : null,
      subtotal: money(order.subtotal),
      shipping_total: money(order.shipping_total),
      tax_total: money(order.tax_total),
      // Legacy rows predating discount columns store null, which reads as 0.
      discount_total: money(order.discount_total),
      discount_code: typeof order.discount_code === 'string' ? order.discount_code : null,
      total: money(order.total),
      ship_to: pickObjectKeys(order.ship_to, DOCUMENT_ADDRESS_KEYS),
      billing_address: pickObjectKeys(order.billing_address, DOCUMENT_ADDRESS_KEYS),
      lines: lines.map((line) => ({
        id: line.id,
        variant_id: text(line, 'variant_id'),
        title: text(line, 'title'),
        sku: text(line, 'sku'),
        quantity: Number(line.quantity),
        unit_price: money(line.unit_price),
        line_total: money(line.line_total),
        currency: text(line, 'currency'),
        tax_lines: (Array.isArray(line.tax_lines) ? line.tax_lines : []).map((entry) => {
          const tax =
            entry !== null && typeof entry === 'object' && !Array.isArray(entry)
              ? (entry as Record<string, Plain>)
              : {};
          return {
            name: tax.name ?? null,
            jurisdiction: tax.jurisdiction ?? null,
            rate_bps: tax.rate_bps ?? null,
            tax: tax.tax ?? null,
            rounding: tax.rounding ?? null,
          };
        }),
      })),
    },
  };
}

export async function applyDimensionTransition(
  sdk: OrdersSdk,
  input: { orderId: string; dimension: Dimension; to: string; reason: string | null; actor: string },
): Promise<{ order: Row; from: string; capture: CaptureResult | null }> {
  const before = await sdk.data.get({ table: 'orders', id: input.orderId });
  const from = String(before[STATE_COLUMN[input.dimension]]);
  const updated = await transitionOrder(sdk, {
    orderId: input.orderId,
    dimension: input.dimension,
    to: input.to,
    reason: input.reason,
    actor: input.actor,
  });
  // Capture-on-fulfillment runs after the transition commits; a capture error must not roll it back.
  let capture: CaptureResult | null = null;
  try {
    capture = await captureOnFulfillment(sdk, {
      orderId: input.orderId,
      dimension: input.dimension,
      from,
      to: input.to,
    });
  } catch {
    // Transition already committed.
    capture = { captured: false };
  }
  const fresh = await sdk.data.get({ table: 'orders', id: input.orderId });
  return { order: fresh ?? updated, from, capture };
}

export async function setFulfillmentState(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'to', 'actor']);
  const orderId = requiredText(body, 'order_id');
  const to = validStateName(body, 'to');
  const actor = requiredText(body, 'actor');
  const order = await requireOrder(sdk, orderId);
  if (text(order, 'state') !== 'open') {
    throw fail('conflict', 'order must be open to update fulfillment state', { reason: 'order_not_open' });
  }
  const previous = text(order, 'fulfillment_state');
  if (previous === to) {
    return {
      order: {
        id: order.id,
        state: text(order, 'state'),
        payment_state: text(order, 'payment_state'),
        fulfillment_state: previous,
      },
      previous,
      replayed: true,
      capture: null,
    };
  }
  const result = await applyDimensionTransition(sdk, {
    orderId,
    dimension: 'fulfillment',
    to,
    reason: null,
    actor,
  });
  return {
    order: {
      id: result.order.id,
      state: text(result.order, 'state'),
      payment_state: text(result.order, 'payment_state'),
      fulfillment_state: text(result.order, 'fulfillment_state'),
    },
    previous: result.from,
    replayed: false,
    capture: result.capture,
  };
}

export async function setReturnState(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'to', 'actor', 'return_id']);
  const orderId = requiredText(body, 'order_id');
  const to = validStateName(body, 'to');
  const actor = requiredText(body, 'actor');
  const returnId = requiredText(body, 'return_id');
  const initial = await requireOrder(sdk, orderId);
  const previous = text(initial, 'return_state');
  if (previous === to) {
    return { order: { id: initial.id, return_state: to }, previous, replayed: true };
  }
  const replayed = await withFreshOrder(sdk, orderId, async (fresh) => {
    const current = text(fresh, 'return_state');
    if (current === to) return true;
    await applyOrderChange(sdk, {
      order: fresh,
      transitions: [{ dimension: 'return', to }],
      kind: 'transition',
      summary: { dimension: 'return', from: current, to, return_id: returnId },
      actor,
      reason: null,
    });
    return false;
  });
  return { order: { id: orderId, return_state: to }, previous, replayed };
}

export async function claimGuestOrders(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['customer_id', 'email']);
  const customerId = requiredText(body, 'customer_id');
  const normalized = validEmail(body.email);

  const response = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id: customerId },
  })) as { customer?: Record<string, unknown> };
  const customer = response?.customer;
  if (customer?.status !== 'active' || !customer.email_verified_at) {
    throw fail('forbidden', 'verified active customer required', { reason: 'email_not_verified' });
  }
  const customerEmail = normalizeEmail(String(customer.email ?? ''));
  if (customerEmail !== normalized) {
    throw fail('forbidden', 'customer email does not match', { reason: 'email_mismatch' });
  }

  const candidates = await listAll(sdk, { table: 'orders', where: { email_normalized: customerEmail } });
  const matching = candidates.filter((row) => row.customer_id === null && text(row, 'state') !== 'draft');

  const orderIds: string[] = [];
  for (const row of matching) {
    const claimed = await withFreshOrder(sdk, row.id, async (fresh) => {
      if (fresh.customer_id !== null || text(fresh, 'state') === 'draft') return false;
      await applyOrderChange(sdk, {
        order: fresh,
        patch: { customer_id: customerId },
        kind: 'claimed',
        summary: { fields: ['customer_id'] },
        actor: `customer:${customerId}`,
      });
      return true;
    });
    if (claimed) orderIds.push(row.id);
  }
  return { claimed_count: orderIds.length, order_ids: orderIds };
}

async function validateAddressInput(sdk: OrdersSdk, value: unknown, key: string): Promise<Record<string, Plain>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('bad_input', `${key} must be an object`);
  }
  const checked = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'validate_address',
    input: { address: value as Plain },
  })) as { address?: unknown; formatted?: unknown };
  if (!checked || checked.address === null || typeof checked.address !== 'object' || Array.isArray(checked.address)) {
    throw fail('bad_input', `${key} could not be validated`);
  }
  return {
    ...(checked.address as Record<string, Plain>),
    ...(typeof checked.formatted === 'string' ? { formatted: checked.formatted } : {}),
  };
}

export async function updateOrderContact(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'customer_id', 'actor', 'email', 'ship_to', 'billing_address']);
  const orderId = requiredText(body, 'order_id');
  const customerId = optionalId(body, 'customer_id');
  const actor = requiredText(body, 'actor');

  let nextEmail: string | undefined;
  let nextEmailHash: string | undefined;
  if (body.email !== undefined) {
    nextEmail = validEmail(body.email);
    nextEmailHash = await emailHashOf(sdk, nextEmail);
  }

  const nextShipTo = body.ship_to === undefined ? undefined : await validateAddressInput(sdk, body.ship_to, 'ship_to');
  const nextBillingAddress =
    body.billing_address === undefined
      ? undefined
      : await validateAddressInput(sdk, body.billing_address, 'billing_address');

  const updated = await withFreshOrder(sdk, orderId, async (order) => {
    if (customerId !== null && (text(order, 'state') === 'draft' || order.customer_id !== customerId)) {
      throw fail('not_found', 'order not found');
    }
    if (
      text(order, 'state') === 'draft' ||
      text(order, 'state') === 'canceled' ||
      text(order, 'fulfillment_state') !== 'unfulfilled'
    ) {
      throw fail('conflict', 'order contact details cannot be edited', { reason: 'order_not_editable' });
    }

    const patch: Record<string, unknown> = {};
    const fields: string[] = [];

    if (nextEmail !== undefined && nextEmailHash !== undefined) {
      if (order.email !== nextEmail || order.email_normalized !== nextEmail || order.email_hash !== nextEmailHash) {
        patch.email = nextEmail;
        patch.email_normalized = nextEmail;
        patch.email_hash = nextEmailHash;
        fields.push('email');
      }
    }

    if (nextShipTo !== undefined) {
      const currentShip =
        order.ship_to !== null && typeof order.ship_to === 'object' ? (order.ship_to as Record<string, unknown>) : null;
      const prevCountry = typeof currentShip?.country === 'string' ? currentShip.country.toUpperCase() : null;
      const nextCountry = typeof nextShipTo.country === 'string' ? nextShipTo.country.toUpperCase() : null;
      if (prevCountry !== null && nextCountry !== prevCountry) {
        throw fail('conflict', 'shipping country cannot be changed after checkout', {
          reason: 'country_change_not_supported',
        });
      }
      if (JSON.stringify(currentShip) !== JSON.stringify(nextShipTo)) {
        patch.ship_to = nextShipTo;
        fields.push('ship_to');
      }
    }

    if (nextBillingAddress !== undefined) {
      const currentBilling =
        order.billing_address !== null && typeof order.billing_address === 'object'
          ? (order.billing_address as Record<string, unknown>)
          : null;
      if (JSON.stringify(currentBilling) !== JSON.stringify(nextBillingAddress)) {
        patch.billing_address = nextBillingAddress;
        fields.push('billing_address');
      }
    }

    if (fields.length === 0) return false;
    await applyOrderChange(sdk, {
      order,
      patch,
      kind: 'contact_updated',
      summary: { fields },
      actor,
    });
    return true;
  });

  return { updated };
}

export async function refundOrderService(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'amount', 'refund_key', 'payment_id', 'actor']);
  const orderId = requiredText(body, 'order_id');
  const amount = requiredText(body, 'amount');
  const refundKey = requiredText(body, 'refund_key');
  const actor = requiredText(body, 'actor');
  const paymentId = optionalId(body, 'payment_id');
  const tender = paymentId === null ? undefined : await tenderFor(sdk, orderId, paymentId);
  const result = await refundOrder(sdk, {
    orderId,
    amount,
    refundKey,
    ...(tender === undefined ? {} : { tender }),
    actor,
  });
  return {
    refunded: result.refunded,
    replayed: result.replayed === true,
    parts: result.parts,
  };
}

async function voidAuthorizedTenders(sdk: OrdersSdk, order: Row, rows: LedgerRow[]): Promise<void> {
  const auths = rows
    .filter((row) => row.kind === 'authorization' && row.status === 'succeeded')
    .sort((a, b) => tenderOf(a) - tenderOf(b));
  for (const auth of auths) {
    const tender = tenderOf(auth);
    if (rows.some((row) => row.kind === 'void' && tenderOf(row) === tender && row.status === 'succeeded')) {
      continue;
    }
    const opKey = `void:cancel:${order.id}:${tender}`;
    const claimed = await sdk.data.insert_if_absent({
      table: 'payments',
      key: ['op_key'],
      row: {
        order_id: order.id,
        tender,
        kind: 'void',
        provider: auth.provider,
        amount: String(auth.amount),
        status: 'pending',
        provider_ref: auth.provider_ref,
        op_key: opKey,
      },
    });
    let target = claimed.row;
    if (!claimed.inserted) {
      if (target.status === 'succeeded') continue;
      if (target.status === 'failed') {
        target = await sdk.data.update({
          table: 'payments',
          id: target.id,
          patch: { status: 'pending', error_code: null },
          expected_version: target.version,
        });
      }
    }
    try {
      await sdk.slots.call({
        slot: 'payment',
        provider: String(auth.provider),
        handler: 'voidPayment',
        input: { session_id: String(auth.provider_ref) },
      });
      await sdk.data.update({
        table: 'payments',
        id: target.id,
        patch: { status: 'succeeded', error_code: null },
        expected_version: target.version,
      });
    } catch (error) {
      const code = codeOf(error) ?? 'internal_error';
      try {
        await sdk.data.update({
          table: 'payments',
          id: target.id,
          patch: { status: 'failed', error_code: code },
          expected_version: target.version,
        });
      } catch (updateError) {
        await sdk.audit.record({
          action: 'orders.payment_void_status_update_failed',
          target: String(target.id),
          details: {
            order_id: order.id,
            void_error_code: code,
            update_error_code: codeOf(updateError) ?? 'internal_error',
          } as Plain,
        });
      }
      throw fail('conflict', 'payment void failed', { reason: 'void_failed' });
    }
  }
}

async function settlePaymentForCancel(sdk: OrdersSdk, order: Row, actor: string): Promise<{ voided: boolean }> {
  const rows = (await listAll(sdk, { table: 'payments', where: { order_id: order.id } })) as LedgerRow[];
  const t = totalsOf(rows);
  if (t.captured > 0n && t.authorized > t.captured) {
    throw fail('conflict', 'partially captured orders cannot be canceled', { reason: 'partially_captured' });
  }
  if (t.captured > t.refunded) {
    await refundOrder(sdk, {
      orderId: order.id,
      amount: String(t.captured - t.refunded),
      refundKey: `cancel:${order.id}`,
      actor,
    });
    return { voided: false };
  }
  if (t.captured === 0n && t.authorized > 0n) {
    await voidAuthorizedTenders(sdk, order, rows);
    return { voided: text(order, 'payment_state') !== 'voided' };
  }
  return { voided: false };
}

type HoldLine = { variant_id?: unknown; location_id?: unknown; quantity?: unknown; backorder?: unknown };

async function returnStock(sdk: OrdersSdk, order: Row) {
  const attemptId = text(order, 'attempt_id');
  const holdId = await holdIdFor(sdk, attemptId);
  let release: { state?: unknown; lines?: unknown } | null = null;
  try {
    release = (await sdk.plugins.call({
      plugin: 'inventory',
      service: 'release',
      input: { attempt_id: holdId },
    })) as { state?: unknown; lines?: unknown };
  } catch (error) {
    if (codeOf(error) !== 'not_found') throw error;
  }
  const holdLines = Array.isArray(release?.lines) ? (release.lines as HoldLine[]) : [];
  const restocked: Array<{ variant_id: string; location_id: string; quantity: number; ref: string }> = [];

  if (release?.state === 'committed') {
    const orderLines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
    const lineByVariant = new Map<string, Row>();
    for (const line of orderLines) {
      const variantId = typeof line.variant_id === 'string' ? line.variant_id : '';
      if (variantId && !lineByVariant.has(variantId)) lineByVariant.set(variantId, line);
    }
    const nonBackorder = holdLines.filter((part) => part.backorder !== true);
    for (const part of nonBackorder) {
      const variantId = String(part.variant_id ?? '');
      const locationId = String(part.location_id ?? '');
      const quantity = Number(part.quantity ?? 0);
      if (!variantId || !locationId || !Number.isInteger(quantity) || quantity <= 0) continue;
      const lineId = lineByVariant.get(variantId)?.id ?? variantId;
      const splitAcrossLocations =
        nonBackorder.filter((item) => String(item.variant_id ?? '') === variantId).length > 1;
      const ref = splitAcrossLocations ? `cancel:${order.id}:${lineId}:${locationId}` : `cancel:${order.id}:${lineId}`;
      await sdk.plugins.call({
        plugin: 'inventory',
        service: 'restock',
        input: { variant_id: variantId, location_id: locationId, quantity, ref, reason: 'cancel' },
      });
      restocked.push({ variant_id: variantId, location_id: locationId, quantity, ref });
    }
  }

  return {
    released: release?.state === 'released',
    restocked,
  };
}

export async function cancelOrder(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['order_id', 'customer_id', 'actor', 'reason']);
  const orderId = requiredText(body, 'order_id');
  const customerId = optionalId(body, 'customer_id');
  const actor = requiredText(body, 'actor');
  const reason = optionalReason(body, 'reason');

  const initial = await loadOrder(sdk, orderId);
  if (
    initial === null ||
    (customerId !== null && (text(initial, 'state') === 'draft' || initial.customer_id !== customerId))
  ) {
    throw fail('not_found', 'order not found');
  }
  if (text(initial, 'state') === 'canceled') {
    return { canceled: true, replayed: true, inventory: null };
  }

  const initialState = text(initial, 'state');
  const initialFulfillment = text(initial, 'fulfillment_state');
  if (initialState !== 'open' && initialState !== 'pending') {
    throw fail('conflict', 'order cannot be canceled in its current state', { reason: 'not_cancelable' });
  }
  if (initialFulfillment !== 'unfulfilled') {
    throw fail('conflict', 'order cannot be canceled after fulfillment started', { reason: 'order_fulfilled' });
  }

  const { voided } = await settlePaymentForCancel(sdk, initial, actor);
  // Restock before marking canceled so an inventory error keeps the order open for safe retry.
  const inventory = await returnStock(sdk, initial);

  const result = await withFreshOrder(sdk, orderId, async (fresh) => {
    if (text(fresh, 'state') === 'canceled') {
      return { canceled: true, replayed: true, inventory: null };
    }
    const transitions: { dimension: Dimension; to: string }[] = [
      { dimension: 'order', to: 'canceled' },
      { dimension: 'fulfillment', to: 'canceled' },
    ];
    if (voided && text(fresh, 'payment_state') === 'authorized') {
      transitions.push({ dimension: 'payment', to: 'voided' });
    }
    await applyOrderChange(sdk, {
      order: fresh,
      transitions,
      kind: 'canceled',
      summary: { inventory, ...(reason === null ? {} : { reason }) },
      actor,
      reason,
    });
    return { canceled: true, replayed: false, inventory };
  });

  if (result.replayed === false) {
    await sdk.audit.record({
      action: 'orders.cancel',
      target: orderId,
      details: { reason, inventory } as Plain,
    });
  }
  return result;
}
