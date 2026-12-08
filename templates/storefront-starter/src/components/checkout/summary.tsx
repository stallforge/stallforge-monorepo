'use client';

import { copy } from '../../copy/checkout.ts';
import type { CartView } from '../../lib/cart.ts';
import { formatMinor } from '../../lib/money.ts';

export function Summary({ cart, busy }: { cart: CartView; busy: boolean }) {
  const total = formatMinor(cart.total, cart.currency);
  return (
    <aside
      aria-labelledby="order-summary"
      aria-busy={busy}
      className={busy ? 'checkout-summary is-updating' : 'checkout-summary'}
    >
      <details open>
        <summary id="order-summary">{copy.orderSummary(total)}</summary>
        <dl>
          <div>
            <dt>{copy.subtotal}</dt>
            <dd>{formatMinor(cart.subtotal, cart.currency)}</dd>
          </div>
          {cart.adjustments.map((adjustment) => (
            <div key={`${adjustment.kind}:${adjustment.label}`}>
              <dt>{adjustment.label}</dt>
              <dd>{formatMinor(adjustment.amount, cart.currency)}</dd>
            </div>
          ))}
          <div>
            <dt>{copy.shipping}</dt>
            <dd>
              {cart.shipping_option_id === null ? copy.calculatedAtCheckout : formatMinor(cart.shipping, cart.currency)}
            </dd>
          </div>
          <div>
            <dt>{copy.tax}</dt>
            <dd>{formatMinor(cart.tax, cart.currency)}</dd>
          </div>
          <div>
            <dt>{copy.total}</dt>
            <dd>{total}</dd>
          </div>
        </dl>
      </details>
      <p role="status" className="visually-hidden">
        {busy ? copy.updatingTotal : copy.totalNow(total)}
      </p>
    </aside>
  );
}
