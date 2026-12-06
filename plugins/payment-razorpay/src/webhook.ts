// The signed Razorpay webhook. The signature is checked over the raw bytes before the body is parsed; the duplicate
// check and the status change are one batch; nothing here calls Razorpay, so the answer comes back at once.
import type { Plain } from '#sdk';
import { type Ctx, codeOf, col, minorOf, type Row, text } from './razorpay.ts';
import { fromEvent, rank } from './status.ts';

type Json = Record<string, unknown>;
const ROUNDS = 3;

const reply = (status: number, body: Record<string, Plain>) => ({ status, body_text: JSON.stringify(body) });

function record(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

export async function handleWebhook(input: Record<string, Plain>, ctx: Ctx) {
  const headers = record(input.headers) ?? {};
  const signature = text(headers['x-razorpay-signature']);
  const raw = text(input.body_base64);
  if (signature === '' || raw === '') return reply(400, { error: 'missing_signature' });
  // Hex HMAC-SHA256 of the body exactly as received, keyed with the webhook secret.
  const expected = await ctx.sdk.crypto.hmac({ secret: 'webhook_secret', data_base64: raw, encoding: 'hex' });
  if (!(await ctx.sdk.crypto.compare({ a: expected, b: signature }))) return reply(400, { error: 'bad_signature' });

  const eventId = text(headers['x-razorpay-event-id']);
  if (eventId === '') return reply(400, { error: 'missing_event_id' });

  let event: Json | null;
  try {
    event = record(JSON.parse(text(input.body_text)));
  } catch {
    // Signed but not JSON: a retry cannot fix it.
    return reply(400, { error: 'bad_json' });
  }
  if (event === null) return reply(400, { error: 'bad_event' });

  const status = fromEvent(text(event.event));
  if (status === null) return reply(200, { ignored: true });
  const payload = record(event.payload);
  const payment = record(record(payload?.payment)?.entity);
  const order = record(record(payload?.order)?.entity);
  const orderId = text(payment?.order_id) || text(order?.id);
  if (orderId === '') return reply(200, { ignored: true });

  for (let round = 0; round < ROUNDS; round += 1) {
    const page = await ctx.sdk.data.list({ table: 'sessions', where: { rzp_order_id: orderId }, limit: 1 });
    const row = page.items[0] as Row | undefined;
    if (row === undefined) return reply(200, { ignored: true });

    const moves = rank(status) > rank(col(row, 'status'));
    const patch: Record<string, string> = { status };
    const paymentId = text(payment?.id);
    if (paymentId !== '' && (status === 'authorized' || status === 'captured')) {
      // A retried payment on the same order is a new payment id; the session follows the one that was paid.
      patch.rzp_payment_id = paymentId;
      const amount = minorOf(payment?.amount);
      const currency = text(payment?.currency);
      if (amount !== '') patch.paid_amount = amount;
      if (currency !== '') patch.paid_currency = currency;
      if (status === 'captured' && amount !== '') patch.captured = amount;
    }
    try {
      await ctx.sdk.data.batch({
        preconditions: [{ kind: 'row_absent', table: 'webhook_events', key: { event_id: eventId } }],
        operations: [
          { op: 'insert', table: 'webhook_events', row: { event_id: eventId } },
          ...(moves
            ? [{ op: 'update' as const, table: 'sessions', id: row.id, patch, expected_version: row.version }]
            : []),
        ],
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'precondition_failed') return reply(200, { duplicate: true });
      if (code === 'version_conflict') continue;
      throw error;
    }
    if (moves) {
      await ctx.sdk.events.emit('payment.status_changed', { session_id: col(row, 'session_id'), status });
    }
    return reply(200, { duplicate: false, changed: moves });
  }
  // Razorpay retries a delivery that does not get a 2xx answer.
  return reply(503, { error: 'busy' });
}
