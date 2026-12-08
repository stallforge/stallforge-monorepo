export type ErrorKey = 'rate_limited' | 'not_found' | 'unavailable' | 'network' | 'bad_input' | 'unknown';
export type Described = { key: ErrorKey; requestId: string | null };
type Failure = {
  ok: false;
  status: number;
  error?: { code?: string; request_id?: string; details?: { reason?: string } | null };
};

/** Maps a failed client result to a copy key. The server's message text is never read. */
export function describeError(result: Failure): Described {
  const requestId = typeof result.error?.request_id === 'string' ? result.error.request_id : null;
  const code = result.error?.code;
  let key: ErrorKey = 'unknown';
  if (result.status === 429 || code === 'rate_limited') key = 'rate_limited';
  else if (result.status === 404 || code === 'not_found') key = 'not_found';
  else if (result.status === 503 || code === 'unavailable') key = 'unavailable';
  else if (result.status === 400 || code === 'bad_input') key = 'bad_input';
  return { key, requestId };
}

export const describeThrown = (): Described => ({ key: 'network', requestId: null });

export type PromotionKey =
  | 'invalid'
  | 'expired'
  | 'not_started'
  | 'minimum'
  | 'does_not_apply'
  | 'used_up'
  | 'sign_in'
  | 'already_used';
const PROMOTION_REASONS: Record<string, PromotionKey> = {
  ended: 'expired',
  not_started: 'not_started',
  min_subtotal_not_met: 'minimum',
  currency_mismatch: 'does_not_apply',
  no_eligible_items: 'does_not_apply',
  code_exhausted: 'used_up',
  sign_in_required: 'sign_in',
  per_customer_limit_exceeded: 'already_used',
};
export function describePromotion(result: Failure): PromotionKey | ErrorKey {
  const reason = result.error?.details?.reason;
  if (typeof reason === 'string' && reason in PROMOTION_REASONS) return PROMOTION_REASONS[reason];
  if (result.status === 404) return 'invalid';
  return describeError(result).key;
}
