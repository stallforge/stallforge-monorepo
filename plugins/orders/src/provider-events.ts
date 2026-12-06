// Provider payment events. A payment plugin verifies its signed webhook, stores the new session status and announces
// `payment.status_changed` with only the session id and the status. This consumer finds the attempt that owns the
// session and finishes it through the same completeAttempt the browser uses, which reads the stored status back from
// the provider. The event text itself is never trusted, so a forged event can at most trigger a read.
import { completeAttempt } from './attempt.ts';
import { paymentEvent } from './payments.ts';
import { fail } from './transitions.ts';
import { type CheckoutSdk, codeOf, record, str, text } from './types.ts';

const PAID = new Set(['authorized', 'captured']);
const ENDED = new Set(['declined', 'canceled']);
/** Statuses worth acting on; created, requires_action, pending and refunded change nothing here. */
const ACTED_ON = new Set([...PAID, ...ENDED]);
const OPEN_STATES = new Set(['session_open', 'abandoned', 'authorized']);

export type EventOutcome =
  | 'placed'
  | 'open'
  | 'failed'
  | 'applied'
  | 'duplicate'
  | 'not_backed'
  | 'ignored'
  | 'unknown_session'
  | 'ambiguous_session';

export async function onProviderEvent(
  sdk: CheckoutSdk,
  payload: Record<string, unknown>,
): Promise<{ outcome: EventOutcome }> {
  const sessionId = payload.session_id;
  const status = payload.status;
  if (typeof sessionId !== 'string' || sessionId === '')
    throw fail('bad_input', 'session_id must be a non-empty string');
  if (typeof status !== 'string' || status === '') throw fail('bad_input', 'status must be a non-empty string');
  if (!ACTED_ON.has(status)) return { outcome: 'ignored' };

  // Only single-tender attempts record their session id; any other session is not this consumer's to finish.
  const page = await sdk.data.list({ table: 'checkout_attempts', where: { session_id: sessionId }, limit: 2 });
  if (page.items.length !== 1) {
    const outcome = page.items.length === 0 ? 'unknown_session' : 'ambiguous_session';
    // Funds held for a session no attempt owns need a person; a decline for one does not.
    if (PAID.has(status)) {
      await sdk.audit.record({
        action: `orders.provider_event_${outcome}`,
        details: { session_id: sessionId, status },
      });
    }
    return { outcome };
  }
  const attempt = page.items[0] as (typeof page.items)[number];
  const provider = text(attempt, 'payment_provider');
  const state = text(attempt, 'state');
  let pendingOrder: string | null = null;
  if (state === 'placed') {
    pendingOrder = await pendingOrderOf(sdk, attempt);
    if (pendingOrder === null) return { outcome: 'ignored' };
  } else if (!OPEN_STATES.has(state) || !PAID.has(status)) {
    // A decline is never final for an open attempt from an event alone: the browser or the reconciliation job decides.
    return { outcome: 'ignored' };
  }

  // Only an event the provider's stored status backs may take the claim, so an event sent by anyone else cannot
  // use up the claim the real one needs.
  const stored = record(
    await sdk.slots.call({ slot: 'payment', handler: 'getStatus', provider, input: { session_id: sessionId } }),
    'payment getStatus',
  );
  if (str(stored.status) !== status) return { outcome: 'not_backed' };

  // The claim is spent before the event is applied: if applying fails, the event is not retried, and the
  // reconciliation job finishes the attempt from the provider's stored status instead.
  const claim = await sdk.inbound.once({ event_id: `${provider}:${sessionId}:${status}` });
  if (!claim.first) return { outcome: 'duplicate' };

  if (pendingOrder !== null) return resolvePending(sdk, provider, sessionId, status);
  const result = await completeAttempt(sdk, { attempt_id: text(attempt, 'attempt_id'), source: 'webhook' });
  return { outcome: result.state };
}

/** The order of a placed attempt when it still waits on a pending authorization. */
async function pendingOrderOf(sdk: CheckoutSdk, attempt: Record<string, unknown>): Promise<string | null> {
  const orderId = attempt.order_id;
  if (typeof orderId !== 'string' || orderId === '') return null;
  const order = await sdk.data.get({ table: 'orders', id: orderId });
  return order.state === 'pending' ? orderId : null;
}

async function resolvePending(
  sdk: CheckoutSdk,
  provider: string,
  sessionId: string,
  status: string,
): Promise<{ outcome: EventOutcome }> {
  try {
    const applied = await paymentEvent(sdk, {
      provider,
      provider_ref: sessionId,
      status: PAID.has(status) ? status : 'failed',
    });
    return { outcome: applied.applied ? 'applied' : 'ignored' };
  } catch (error) {
    if (codeOf(error) === 'not_found') return { outcome: 'ignored' };
    throw error;
  }
}
