import { cookies } from 'next/headers';
import { CartLines } from '../../components/cart-lines.tsx';
import { copy } from '../../copy/cart.ts';
import { loadCart } from '../../lib/cart.ts';
import { formatMinor } from '../../lib/money.ts';
import { store } from '../../lib/store.ts';
import { applyCodeAction, removeCodeAction } from '../actions/cart.ts';

export const dynamic = 'force-dynamic';

const NOTICE_KEYS = [
  'updated',
  'removed',
  'code_applied',
  'code_removed',
  'quantity_failed',
  'code_invalid',
  'code_refused',
  'failed',
  'merged',
] as const;

export default async function CartPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { env, client } = store();
  const query = await searchParams;
  const noticeRaw = typeof query.notice === 'string' ? query.notice : undefined;
  const reason = typeof query.reason === 'string' ? query.reason : undefined;
  const notice = NOTICE_KEYS.find((key) => key === noticeRaw);
  const cart = await loadCart({
    client,
    cookies: await cookies(),
    siteUrl: env.siteUrl,
    currency: env.currency,
  });
  if (cart === null || cart.lines.length === 0) {
    return (
      <>
        <h1>{copy.emptyHeading}</h1>
        <p>{copy.emptyBody}</p>
        {notice === 'merged' ? <p role="status">{copy.notices('merged')}</p> : null}
        <a href="/shop">{copy.continueShopping}</a>
      </>
    );
  }
  const count = cart.lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <>
      <h1>{copy.heading(count)}</h1>
      <p role="status">{notice ? copy.notices(notice, reason) : ''}</p>
      <CartLines cart={cart} />
      <form action={applyCodeAction} className="discount-form">
        <label htmlFor="code">{copy.discountCode}</label>
        <input id="code" name="code" autoComplete="off" />
        <button type="submit" className="button-secondary">
          {copy.apply}
        </button>
      </form>
      <section aria-labelledby="summary" className="order-summary">
        <h2 id="summary">{copy.orderSummary}</h2>
        <dl>
          <div>
            <dt>{copy.subtotal}</dt>
            <dd>{formatMinor(cart.subtotal, cart.currency)}</dd>
          </div>
          {cart.adjustments.map((adjustment) => (
            <div key={`${adjustment.kind}:${adjustment.label}`}>
              <dt>{adjustment.label}</dt>
              <dd>
                {adjustment.kind === 'discount' && !adjustment.amount.startsWith('-')
                  ? `-${formatMinor(adjustment.amount, cart.currency)}`
                  : formatMinor(adjustment.amount, cart.currency)}
              </dd>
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
            <dd>{formatMinor(cart.total, cart.currency)}</dd>
          </div>
        </dl>
        {cart.adjustments.length > 0 ? (
          <form action={removeCodeAction}>
            <button type="submit" className="button-secondary">
              {copy.removeCode}
            </button>
          </form>
        ) : null}
        <a className="button" href="/checkout">
          {copy.goToCheckout}
        </a>
      </section>
    </>
  );
}
