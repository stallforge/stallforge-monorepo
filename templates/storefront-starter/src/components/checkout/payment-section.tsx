'use client';

import { useEffect, useState } from 'react';
import type { PlaceState } from '../../app/actions/checkout.ts';
import { copy } from '../../copy/checkout.ts';
import type { Adapter } from '../../payment/index.ts';

type Props = {
  state: PlaceState;
  adapter: { ok: true; value: Adapter } | { ok: false; error: 'not_supported' };
  originsOk: boolean;
  scriptOrigins: string[];
  nonce: string;
  declined: boolean;
  onProof(proof: { token?: string; provider_payload?: Record<string, string> }): void;
  onError(code: string): void;
};

export function PaymentSection({ state, adapter, originsOk, scriptOrigins, nonce, declined, onProof, onError }: Props) {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const listener = () => setBlocked(true);
    document.addEventListener('securitypolicyviolation', listener);
    return () => document.removeEventListener('securitypolicyviolation', listener);
  }, []);

  if (!originsOk) {
    return (
      <section aria-labelledby="payment">
        <h2 id="payment">{copy.payment}</h2>
        <h3>{copy.originsErrorHeading}</h3>
        <p>{copy.originsErrorBody}</p>
        <a href="/checkout">{copy.tryAgain}</a>
      </section>
    );
  }
  if (blocked) {
    return (
      <section aria-labelledby="payment">
        <h2 id="payment">{copy.payment}</h2>
        <h3>{copy.blockedHeading}</h3>
        <p>{copy.blockedBody}</p>
        <a href="/checkout">{copy.tryAgain}</a>
      </section>
    );
  }
  if (!adapter.ok) {
    return (
      <section aria-labelledby="payment">
        <h2 id="payment">{copy.payment}</h2>
        <p role="alert">{copy.paymentUnsupported}</p>
      </section>
    );
  }
  return (
    <section aria-labelledby="payment">
      <h2 id="payment">{copy.payment}</h2>
      {declined ? <p role="alert">{copy.declined}</p> : null}
      {state.status === 'payment' ? (
        adapter.value.render({
          client: state.client,
          scriptOrigins,
          nonce,
          onProof,
          onError,
        })
      ) : (
        <p>{copy.paymentAfterPlace}</p>
      )}
    </section>
  );
}
