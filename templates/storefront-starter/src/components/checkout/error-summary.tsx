'use client';

import { useEffect, useRef } from 'react';
import type { PlaceState } from '../../app/actions/checkout.ts';
import { copy } from '../../copy/checkout.ts';

function messageFor(state: PlaceState): string | null {
  if (state.status !== 'error') return null;
  const outcome = state.outcome;
  switch (outcome.kind) {
    case 'terms_required':
      return copy.acceptTerms;
    case 'policy_changed':
      return copy.changedTerms;
    case 'changed':
      return copy.changedOrder;
    case 'conflict':
      return copy.conflict;
    case 'in_flight':
      return copy.inFlight;
    case 'rate_limited':
      return copy.rateLimited;
    case 'unavailable':
      return copy.unavailable;
    case 'blocked':
      if (outcome.reason === 'origins_error') return copy.paymentOptionsError;
      if (outcome.reason === 'policy_not_set') return copy.pausedBody;
      if (outcome.reason === 'empty_cart') return copy.emptyHeading;
      return copy.policyLoadError;
    case 'error':
      return copy.unavailable;
    default:
      return copy.unavailable;
  }
}

export function ErrorSummary({ state }: { state: PlaceState }) {
  const ref = useRef<HTMLDivElement>(null);
  const message = messageFor(state);
  useEffect(() => {
    if (message !== null) ref.current?.focus();
  }, [message]);
  if (message === null) return null;
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="checkout-errors">
      <h2>{copy.errorsHeading(1)}</h2>
      <p>{message}</p>
    </div>
  );
}
