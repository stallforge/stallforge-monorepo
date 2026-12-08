// orders/page.tsx
import Link from 'next/link';
import { copy, statusWord } from '../../../copy/account.ts';
import { listOrders } from '../../../lib/account.ts';
import { accountDeps, answerOrRedirect } from '../../../lib/account-deps.ts';
import { formatMinor } from '../../../lib/money.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.ordersTitle };

const CURSOR = /^[A-Za-z0-9_=.-]{1,512}$/; // VERIFY: the cursor alphabet the list route issues; it is passed back unchanged
type Summary = {
  id: string;
  number: string | null;
  state: string;
  payment_state: string;
  fulfillment_state: string;
  currency: string;
  total: string;
  placed_at: string | null;
};
const date = (value: string | null) =>
  value ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(new Date(value)) : '';

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const { cursor } = await searchParams;
  const deps = await accountDeps();
  const target = cursor ? `/account/orders?cursor=${encodeURIComponent(cursor)}` : '/account/orders';
  const answer = answerOrRedirect(
    await listOrders(deps, cursor && CURSOR.test(cursor) ? cursor : null),
    target,
    deps.siteUrl,
  );
  if (answer === null || !answer.ok)
    return (
      <div className="account-page">
        <h1>{copy.ordersTitle}</h1>
        <p role="alert">{copy.sectionError}</p>
      </div>
    );
  const page = answer.body as { items: Summary[]; next_cursor: string | null };
  if (page.items.length === 0) {
    return (
      <div className="account-page">
        <h1>{copy.ordersTitle}</h1>
        <h2>{copy.noOrders}</h2>
        <Link href="/shop">{copy.startShopping}</Link>
      </div>
    );
  }
  return (
    <div className="account-page">
      <h1>{copy.ordersTitle}</h1>
      <ul className="order-list">
        {page.items.map((order) => (
          <li key={order.id}>
            <p>
              <strong>{order.number ?? order.id}</strong> {date(order.placed_at)}
            </p>
            <p>
              {statusWord(order.state)}, {statusWord(order.payment_state)}, {statusWord(order.fulfillment_state)}
            </p>
            <p>{formatMinor(order.total, order.currency)}</p>
            <Link href={`/account/orders/${encodeURIComponent(order.id)}`}>
              {copy.viewOrder}
              <span className="visually-hidden"> {order.number}</span>
            </Link>
          </li>
        ))}
      </ul>
      {page.next_cursor ? (
        <Link href={`/account/orders?cursor=${encodeURIComponent(page.next_cursor)}`} rel="next">
          {copy.olderOrders}
        </Link>
      ) : null}
    </div>
  );
}
