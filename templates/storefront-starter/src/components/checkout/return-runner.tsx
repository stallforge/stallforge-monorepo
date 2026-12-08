'use client';

import { useEffect, useState } from 'react';
import { checkStatus } from '../../app/actions/checkout.ts';
import { copy } from '../../copy/order.ts';

export function ReturnRunner() {
  const [showChoices, setShowChoices] = useState(false);

  useEffect(() => {
    void checkStatus();
    const timer = window.setTimeout(() => setShowChoices(true), 60_000);
    return () => window.clearTimeout(timer);
  }, []);

  if (!showChoices) return <p>{copy.pendingBody}</p>;
  return (
    <div>
      <p>{copy.stillWaiting}</p>
      <form action={checkStatus}>
        <button type="submit" className="button-secondary">
          {copy.keepWaiting}
        </button>
      </form>
      <p>
        <a href="/checkout">{copy.returnToCheckout}</a>
      </p>
    </div>
  );
}
