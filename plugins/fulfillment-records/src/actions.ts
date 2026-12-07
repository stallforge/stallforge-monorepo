import type { Plain, PluginContext } from '#sdk';
import {
  actorOf,
  asRecord,
  fail,
  idempotencyKeyOf,
  listAll,
  loadOrder,
  onlyKeys,
  optionalText,
  type Row,
  type Sdk,
  textOf,
} from './common.ts';

async function activeFulfillments(sdk: Sdk, orderId: string): Promise<Row[]> {
  const rows = await listAll(sdk, 'fulfillments', { order_id: orderId });
  return rows.filter((row) => row.status !== 'canceled');
}

async function audit(sdk: Sdk, action: string, orderId: string, details: Record<string, Plain>): Promise<void> {
  await sdk.audit.record({
    action: `fulfillments.${action}`,
    target: orderId,
    details,
  });
}

async function deleteHold(sdk: Sdk, orderId: string): Promise<void> {
  const holds = await listAll(sdk, 'order_holds', { order_id: orderId });
  for (const hold of holds) {
    await sdk.data.delete({ table: 'order_holds', id: hold.id, expected_version: hold.version });
  }
}

function refundView(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    order_id: row.order_id,
    refund_key: row.refund_key,
    amount: row.amount,
    currency: row.currency,
    payment_id: row.payment_id ?? null,
    reason: row.reason ?? null,
    actor: row.actor,
    created_at: row.created_at,
  };
}

function noteView(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    order_id: row.order_id,
    body: row.body,
    actor: row.actor,
    redacted: row.redacted === true,
    created_at: row.created_at,
  };
}

const AMOUNT_RE = /^[1-9][0-9]{0,18}$/;

export async function cancelOrder(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  const body = asRecord(request.body) ?? {};
  onlyKeys(body, ['reason'], 'body');
  const reason = optionalText(body.reason, 'reason', 500);
  const actor = actorOf(request as Record<string, unknown>);
  const order = await loadOrder(ctx, orderId);
  if (order.state === 'canceled') {
    return { status: 200, body: { canceled: true, replayed: true } };
  }

  await ctx.sdk.data.insert_if_absent({
    table: 'order_holds',
    key: ['order_id'],
    row: { order_id: orderId, reason },
  });

  const active = await activeFulfillments(ctx.sdk, orderId);
  if (active.length > 0) {
    await deleteHold(ctx.sdk, orderId);
    throw fail('conflict', 'order has active fulfillments', {
      reason: 'fulfillments_active',
      fulfillment_ids: active.map((row) => row.id),
    });
  }

  let result: { canceled: boolean; replayed?: boolean; inventory: Plain };
  try {
    result = (await ctx.sdk.plugins.call({
      plugin: 'orders',
      service: 'cancel_order',
      input: { order_id: orderId, actor, ...(reason ? { reason } : {}) },
    })) as { canceled: boolean; replayed?: boolean; inventory: Plain };
  } catch (error) {
    await deleteHold(ctx.sdk, orderId);
    throw error;
  }

  await audit(ctx.sdk, 'order_canceled', orderId, { has_reason: reason !== null });
  await ctx.sdk.events.emit('order.canceled', { order_id: orderId });
  return {
    status: 200,
    body: {
      canceled: true,
      replayed: result.replayed === true,
      inventory: result.inventory,
    },
  };
}

export async function createRefund(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  const refundKey = idempotencyKeyOf(request);
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['amount', 'payment_id', 'reason'], 'body');
  if (typeof body.amount !== 'string' || !AMOUNT_RE.test(body.amount)) {
    throw fail('bad_input', 'amount must be a digit string of 1 to 19 digits without a leading zero');
  }
  const paymentId = optionalText(body.payment_id, 'payment_id');
  const reason = optionalText(body.reason, 'reason', 500);
  const actor = actorOf(request as Record<string, unknown>);
  const order = await loadOrder(ctx, orderId);

  const result = (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'refund_order',
    input: {
      order_id: orderId,
      amount: body.amount,
      refund_key: refundKey,
      actor,
      ...(paymentId ? { payment_id: paymentId } : {}),
    },
  })) as { refunded: string; replayed?: boolean; parts: Plain };

  const inserted = await ctx.sdk.data.insert_if_absent({
    table: 'refunds',
    key: ['order_id', 'refund_key'],
    row: {
      order_id: orderId,
      refund_key: refundKey,
      amount: result.refunded,
      currency: order.currency,
      payment_id: paymentId,
      reason,
      actor,
    },
  });

  if (inserted.inserted) {
    await audit(ctx.sdk, 'refund_created', orderId, {
      refund_id: inserted.row.id,
      amount: result.refunded,
      currency: order.currency,
    });
    await ctx.sdk.events.emit('order.refunded', {
      order_id: orderId,
      refund_id: inserted.row.id,
    });
  }

  return {
    status: 200,
    body: {
      refund: refundView(inserted.row as Row),
      replayed: !inserted.inserted,
      parts: result.parts,
    },
  };
}

export async function listRefunds(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  await loadOrder(ctx, orderId);
  const rows = await listAll(ctx.sdk, 'refunds', { order_id: orderId });
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return { status: 200, body: { items: rows.map(refundView) } };
}

export async function updateContact(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['email', 'ship_to', 'billing_address'], 'body');
  const fields = ['email', 'ship_to', 'billing_address'].filter((key) => body[key] !== undefined);
  if (fields.length === 0) throw fail('bad_input', 'at least one of email, ship_to, billing_address is required');
  await loadOrder(ctx, orderId);
  const active = await activeFulfillments(ctx.sdk, orderId);
  if (active.length > 0) {
    throw fail('conflict', 'order contact cannot be edited while fulfillments are active', {
      reason: 'order_not_editable',
      cause: 'fulfillments_exist',
    });
  }
  const actor = actorOf(request as Record<string, unknown>);
  const input: Record<string, Plain> = { order_id: orderId, actor };
  for (const key of fields) input[key] = body[key] as Plain;

  const result = (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'update_order_contact',
    input,
  })) as { updated?: boolean };

  if (result.updated === true) {
    await audit(ctx.sdk, 'contact_updated', orderId, { fields });
    await ctx.sdk.events.emit('order.contact_updated', { order_id: orderId });
  }
  return { status: 200, body: result };
}

export async function addNote(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  idempotencyKeyOf(request);
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['text'], 'body');
  if (typeof body.text !== 'string') throw fail('bad_input', 'text must be a string');
  const text = body.text.trim();
  if (text.length < 1 || text.length > 2000) {
    throw fail('bad_input', 'text must be 1 to 2000 characters');
  }
  await loadOrder(ctx, orderId);
  const row = (await ctx.sdk.data.insert({
    table: 'order_notes',
    row: {
      order_id: orderId,
      body: text,
      actor: actorOf(request as Record<string, unknown>),
      redacted: false,
    },
  })) as Row;
  await audit(ctx.sdk, 'note_added', orderId, { note_id: row.id });
  return { status: 201, body: noteView(row) };
}

export async function listNotes(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  await loadOrder(ctx, orderId);
  const rows = await listAll(ctx.sdk, 'order_notes', { order_id: orderId });
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return { status: 200, body: { items: rows.map(noteView) } };
}
