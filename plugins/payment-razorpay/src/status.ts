// Maps Razorpay payment statuses and webhook events to the payment contract statuses. Pure, no I/O.

export type Status =
  | 'created'
  | 'requires_action'
  | 'pending'
  | 'authorized'
  | 'captured'
  | 'declined'
  | 'canceled'
  | 'refunded';

/** Razorpay payment statuses: created, authorized, captured, refunded, failed. Anything else is unknown (null). */
export function fromPayment(status: string): Status | null {
  switch (status) {
    case 'created':
      return 'pending';
    case 'authorized':
      return 'authorized';
    case 'captured':
      return 'captured';
    case 'refunded':
      return 'refunded';
    case 'failed':
      return 'declined';
    default:
      return null;
  }
}

/** The webhook events this plugin acts on. Any other event is acknowledged and ignored (null). */
export function fromEvent(event: string): Status | null {
  switch (event) {
    case 'payment.authorized':
      return 'authorized';
    case 'payment.captured':
    case 'order.paid':
      return 'captured';
    case 'payment.failed':
      return 'declined';
    case 'payment.pending':
      return 'pending';
    default:
      return null;
  }
}

// Webhooks arrive in any order, so a status that ranks at or below the stored one is ignored. `declined` ranks with
// `pending`, below `authorized`, so a later successful attempt on the same Razorpay order still applies.
const RANK: Record<string, number> = {
  created: 0,
  requires_action: 0,
  pending: 1,
  declined: 1,
  canceled: 1,
  authorized: 2,
  captured: 3,
  refunded: 4,
};

export const rank = (status: string): number => RANK[status] ?? -1;
export const isPaid = (status: string): boolean => status === 'authorized' || status === 'captured';
