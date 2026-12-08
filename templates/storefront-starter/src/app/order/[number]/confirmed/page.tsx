import { cookies } from 'next/headers';
import { FocusOnMount } from '../../../../components/checkout/focus-on-mount.tsx';
import { copy } from '../../../../copy/order.ts';
import { formatMinor } from '../../../../lib/money.ts';
import { LAST_ORDER_COOKIE, orderView, readLastOrder, readPublicOrder } from '../../../../lib/order-view.ts';
import { store } from '../../../../lib/store.ts';

export const dynamic = 'force-dynamic';

export default async function ConfirmedPage({ params }: { params: Promise<{ number: string }> }) {
  const { number: raw } = await params;
  const number = decodeURIComponent(raw);
  const last = readLastOrder((await cookies()).get(LAST_ORDER_COOKIE)?.value);
  const notFound = <h1 tabIndex={-1}>{copy.notFound}</h1>;
  if (last === null || last.number !== number) return notFound;

  const result = await store()
    .client.lookupOrder({ body: { number: last.number, email: last.email } })
    .catch(() => null);
  if (result === null) return <p role="alert">{copy.loadError(number)}</p>;
  if (!result.ok) return result.status === 429 ? <p role="status">{copy.rateLimited}</p> : notFound;

  const publicOrder = readPublicOrder(result.body);
  if (publicOrder === null) return notFound;
  const view = orderView(publicOrder);

  return (
    <>
      <FocusOnMount>
        <h1 tabIndex={-1}>{copy.thanks(view.number)}</h1>
      </FocusOnMount>
      <p>{copy.confirmationSentTo(last.email)}</p>
      <p>
        {copy.orderStatus}: {view.statusWords.order}
      </p>
      <p>
        {copy.paymentStatus}: {view.statusWords.payment}
      </p>
      <dl>
        {view.totals.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{formatMinor(row.amount, view.currency)}</dd>
          </div>
        ))}
      </dl>
      <p>{copy.guestLookup}</p>
      <p>
        <a href="/shop">{copy.continueShopping}</a>
      </p>
      <p>
        <a href="/account/orders">{copy.viewOrder}</a>
        {' · '}
        <a href="/account/register">{copy.createAccount}</a>
      </p>
    </>
  );
}
