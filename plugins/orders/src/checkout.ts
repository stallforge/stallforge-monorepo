import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const SERIES = 'live';
const SNAPSHOT_VERSION = 1;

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

/** Test-only kill switch on globalThis so it reaches the loaded plugin module instance. */
const KILL_KEY = '__stallforge_orders_kill_after__';

export function setKillAfter(step: string | null): void {
  (globalThis as Record<string, unknown>)[KILL_KEY] = step;
}

function maybeKill(step: string): void {
  const current = (globalThis as Record<string, unknown>)[KILL_KEY];
  if (current === step) {
    (globalThis as Record<string, unknown>)[KILL_KEY] = null;
    throw fail('unavailable', `killed after ${step}`);
  }
}

async function loadAttempt(ctx: PluginContext, attemptId: string): Promise<Row> {
  const page = await ctx.sdk.data.list({
    table: 'checkout_attempts',
    where: { attempt_id: attemptId },
    limit: 1,
  });
  const row = page.items[0] as Row | undefined;
  if (!row) throw fail('not_found', `checkout attempt ${attemptId} was not found`);
  return row;
}

async function patchAttempt(ctx: PluginContext, attempt: Row, patch: Record<string, Plain>): Promise<Row> {
  return (await ctx.sdk.data.update({
    table: 'checkout_attempts',
    id: String(attempt.id),
    patch,
    expected_version: attempt.version,
  })) as Row;
}

async function loadOrder(ctx: PluginContext, orderId: string): Promise<Row> {
  return (await ctx.sdk.data.get({ table: 'orders', id: orderId })) as Row;
}

type SnapLine = {
  line_id?: string;
  variant_id: string;
  title: string;
  sku: string;
  quantity: number;
  unit_price: string;
  line_total: string;
  tax_class: string;
  tax_lines: Plain;
};

type Snapshot = {
  currency: string;
  ship_to: Plain;
  subtotal: string;
  shipping: string;
  tax: string;
  total: string;
  lines: SnapLine[];
};

async function orderAnswer(ctx: PluginContext, orderId: string): Promise<Plain> {
  const order = await loadOrder(ctx, orderId);
  const lines = await ctx.sdk.data.list({ table: 'order_lines', where: { order_id: orderId }, limit: 200 });
  return {
    status: 201,
    body: {
      ...order,
      lines: lines.items as Plain[],
    },
  };
}

async function ensureReserved(ctx: PluginContext, attempt: Row, attemptId: string, snap: Snapshot): Promise<Row> {
  if (['reserved', 'authorized', 'placed'].includes(String(attempt.state))) return attempt;
  const held = await ctx.sdk.plugins.call({
    plugin: 'inventory',
    service: 'reserve',
    input: {
      attempt_id: attemptId,
      lines: snap.lines.map((line) => ({
        variant_id: line.variant_id,
        quantity: line.quantity,
      })),
      hold_seconds: 900,
    },
  });
  void held;
  const next = await patchAttempt(ctx, attempt, { state: 'reserved' });
  maybeKill('reserve');
  return next;
}

async function ensureAuthorized(
  ctx: PluginContext,
  attempt: Row,
  attemptId: string,
  snap: Snapshot,
  provider: string,
  token: string,
): Promise<Row> {
  if (['authorized', 'placed'].includes(String(attempt.state))) return attempt;

  let sessionId =
    attempt.payment_session_id === null || attempt.payment_session_id === undefined
      ? null
      : String(attempt.payment_session_id);

  if (sessionId === null) {
    const session = (await ctx.sdk.slots.call({
      slot: 'payment',
      handler: 'createSession',
      provider,
      input: {
        order_id: attemptId,
        amount: snap.total,
        currency: snap.currency,
        capture_method: 'automatic',
      },
    })) as { session_id: string };
    sessionId = String(session.session_id);
    attempt = await patchAttempt(ctx, attempt, {
      payment_session_id: sessionId,
      payment_provider: provider,
    });
    maybeKill('createSession');
  }

  const authorized = (await ctx.sdk.slots.call({
    slot: 'payment',
    handler: 'authorize',
    provider,
    input: { session_id: sessionId, token },
  })) as { status: string; code?: string | null };

  if (authorized.status !== 'authorized') {
    await ctx.sdk.plugins.call({
      plugin: 'inventory',
      service: 'release',
      input: { attempt_id: attemptId },
    });
    await patchAttempt(ctx, attempt, {
      state: 'failed',
      error_code: String(authorized.code ?? 'card_declined'),
    });
    throw fail('card_declined', 'payment authorization failed', {
      status: authorized.status,
      code: authorized.code ?? null,
    });
  }

  const next = await patchAttempt(ctx, attempt, { state: 'authorized' });
  maybeKill('authorize');
  return next;
}

async function ensurePlaced(ctx: PluginContext, attempt: Row, attemptId: string, snap: Snapshot): Promise<Row> {
  if (String(attempt.state) === 'placed' && attempt.order_id) return attempt;

  const existingOrders = await ctx.sdk.data.list({
    table: 'orders',
    where: { attempt_id: attemptId },
    limit: 1,
  });
  const existing = existingOrders.items[0] as Row | undefined;
  if (existing) {
    const next = await patchAttempt(ctx, attempt, {
      state: 'placed',
      order_id: String(existing.id),
      error_code: null,
    });
    maybeKill('placed');
    return next;
  }

  const allocated = await ctx.sdk.numbers.allocate({
    series: SERIES,
    document_type: 'order',
    document_id: attemptId,
  });
  maybeKill('allocate');

  const placedAt = new Date().toISOString();
  const provider = String(attempt.payment_provider ?? 'payment-manual');
  const sessionId = String(attempt.payment_session_id ?? '');

  const orderRow = {
    series: SERIES,
    number: allocated.number,
    currency: snap.currency,
    state: 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    subtotal: snap.subtotal,
    shipping_total: snap.shipping,
    tax_total: snap.tax,
    total: snap.total,
    ship_to: snap.ship_to,
    exchange_rate: '1',
    snapshot_version: SNAPSHOT_VERSION,
    attempt_id: attemptId,
    placed_at: placedAt,
  };

  // Host assigns order id on insert; lines need that id. Insert order first, then batch the rest.
  const order = (await ctx.sdk.data.insert({ table: 'orders', row: orderRow })) as Row;
  maybeKill('insert_order');

  const linesPage = await ctx.sdk.data.list({
    table: 'order_lines',
    where: { order_id: String(order.id) },
    limit: 1,
  });
  if (linesPage.items.length === 0) {
    await ctx.sdk.data.batch({
      preconditions: [{ kind: 'row_exists', table: 'checkout_attempts', id: String(attempt.id) }],
      operations: [
        ...snap.lines.map((line) => ({
          op: 'insert' as const,
          table: 'order_lines',
          row: {
            order_id: String(order.id),
            variant_id: line.variant_id,
            title: line.title,
            sku: line.sku,
            unit_price: line.unit_price,
            quantity: line.quantity,
            line_total: line.line_total,
            tax_class: line.tax_class,
            tax_lines: line.tax_lines,
            currency: snap.currency,
          },
        })),
        {
          op: 'insert' as const,
          table: 'payments',
          row: {
            order_id: String(order.id),
            provider,
            kind: 'authorization',
            amount: snap.total,
            status: 'authorized',
            provider_ref: sessionId,
          },
        },
        {
          op: 'update' as const,
          table: 'checkout_attempts',
          id: String(attempt.id),
          patch: {
            state: 'placed',
            order_id: String(order.id),
            error_code: null,
          },
          expected_version: attempt.version,
        },
      ],
    });
  } else {
    await patchAttempt(ctx, attempt, {
      state: 'placed',
      order_id: String(order.id),
      error_code: null,
    });
  }

  const next = await loadAttempt(ctx, attemptId);
  maybeKill('placed');
  return next;
}

async function ensureCommitted(ctx: PluginContext, attempt: Row, attemptId: string): Promise<Row> {
  if (attempt.committed === true) return attempt;
  await ctx.sdk.plugins.call({
    plugin: 'inventory',
    service: 'commit',
    input: { attempt_id: attemptId },
  });
  const next = await patchAttempt(ctx, attempt, { committed: true });
  maybeKill('commit');
  return next;
}

async function ensureEmitted(ctx: PluginContext, attempt: Row, orderId: string): Promise<Row> {
  if (attempt.emitted === true) return attempt;
  await ctx.sdk.events.emit('order.placed', { order_id: orderId });
  const next = await patchAttempt(ctx, attempt, { emitted: true });
  maybeKill('emit');
  return next;
}

/**
 * Run or resume the checkout saga for one idempotency key.
 */
export async function runCheckout(
  ctx: PluginContext,
  input: {
    attempt_id: string;
    cart_id: string;
    payment: { provider: string; token: string };
  },
): Promise<Plain> {
  const attemptId = textOf(input.attempt_id, 'attempt_id');
  const cartId = textOf(input.cart_id, 'cart_id');
  const provider = textOf(input.payment?.provider, 'payment.provider');
  const token = textOf(input.payment?.token, 'payment.token');

  const inserted = await ctx.sdk.data.insert_if_absent({
    table: 'checkout_attempts',
    key: ['attempt_id'],
    row: {
      attempt_id: attemptId,
      state: 'started',
      order_id: null,
      committed: false,
      emitted: false,
      error_code: null,
      cart_id: cartId,
      payment_provider: provider,
      payment_session_id: null,
    },
  });

  let attempt = inserted.row as Row;
  if (String(attempt.state) === 'failed') {
    throw fail(String(attempt.error_code ?? 'card_declined'), 'checkout previously failed');
  }

  if (String(attempt.state) === 'placed' || attempt.order_id) {
    attempt = await finalize(ctx, attempt, attemptId);
    return orderAnswer(ctx, String(attempt.order_id));
  }

  // Fresh or mid-flight attempt: price now, then continue from the current state.
  const snap = (await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'snapshot',
    input: { cart_id: cartId },
  })) as Snapshot;
  maybeKill('snapshot');

  try {
    attempt = await ensureReserved(ctx, attempt, attemptId, snap);
    attempt = await ensureAuthorized(ctx, attempt, attemptId, snap, provider, token);
    attempt = await ensurePlaced(ctx, attempt, attemptId, snap);
    attempt = await finalize(ctx, attempt, attemptId);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'unavailable' && String((error as Error).message).startsWith('killed after')) throw error;
    throw error;
  }

  return orderAnswer(ctx, String(attempt.order_id));
}

async function finalize(ctx: PluginContext, attempt: Row, attemptId: string): Promise<Row> {
  let current = attempt;
  if (!current.order_id) {
    throw fail('conflict', 'finalize needs an order id');
  }
  const orderId = String(current.order_id);
  current = await ensureCommitted(ctx, current, attemptId);
  current = await ensureEmitted(ctx, current, orderId);
  return current;
}

function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

function headersOf(request: Record<string, Plain>): Record<string, string> {
  const raw = asRecord(request.headers) ?? {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
  }
  return out;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async checkout(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['cart_id', 'payment'], 'body');
    const cartId = textOf(body.cart_id, 'cart_id');
    const payment = asRecord(body.payment);
    if (payment === null) throw fail('bad_input', 'payment must be an object');
    onlyKeys(payment, ['provider', 'token'], 'payment');
    const provider = textOf(payment.provider, 'payment.provider');
    const token = textOf(payment.token, 'payment.token');

    const headers = headersOf(request);
    const attemptId = headers['idempotency-key'];
    if (!attemptId) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');

    return runCheckout(ctx, {
      attempt_id: attemptId,
      cart_id: cartId,
      payment: { provider, token },
    });
  },

  async getOrder(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    let order: Row;
    try {
      order = (await ctx.sdk.data.get({ table: 'orders', id: orderId })) as Row;
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `order ${orderId} was not found`);
      throw error;
    }
    const lines = await ctx.sdk.data.list({ table: 'order_lines', where: { order_id: orderId }, limit: 200 });
    return { status: 200, body: { ...order, lines: lines.items as Plain[] } };
  },
};
