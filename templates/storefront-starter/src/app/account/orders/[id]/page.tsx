import { notFound } from 'next/navigation';
import { copy, statusWord } from '../../../../copy/account.ts';
import { getOrder } from '../../../../lib/account.ts';
import { accountDeps, answerOrRedirect } from '../../../../lib/account-deps.ts';
import { formatMinor } from '../../../../lib/money.ts';

export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
type Line = { title: string; sku: string; unit_price: string; quantity: number; line_total: string; currency: string };
type Address = Record<string, string | null> | null;
type Detail = {
  id: string;
  number: string | null;
  state: string;
  payment_state: string;
  fulfillment_state: string;
  currency: string;
  subtotal: string;
  shipping_total: string;
  tax_total: string;
  discount_total: string;
  total: string;
  ship_to: Address;
  billing_address: Address;
  lines: Line[];
};

function AddressBlock({ title, address }: { title: string; address: Address }) {
  if (address === null) return null;
  const rows = [
    `${address.first_name ?? ''} ${address.last_name ?? ''}`.trim(),
    address.company,
    address.line1,
    address.line2,
    `${address.postal_code ?? ''} ${address.city ?? ''}`.trim(),
    address.country,
  ];
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <address>
        {rows.filter(Boolean).map((row) => (
          <span key={row} className="address-row">
            {row}
          </span>
        ))}
      </address>
    </section>
  );
}

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID.test(id)) notFound();
  const deps = await accountDeps();
  const answer = answerOrRedirect(await getOrder(deps, id), `/account/orders/${id}`, deps.siteUrl);
  if (answer !== null && answer.status === 404) notFound(); // a foreign, missing and draft order answer the same
  if (answer === null || !answer.ok)
    return (
      <div className="account-page">
        <p role="alert">{copy.sectionError}</p>
      </div>
    );
  const order = (answer.body as { order: Detail }).order;
  const money = (value: string) => formatMinor(value, order.currency);
  return (
    <div className="account-page">
      <h1>{copy.orderTitle(order.number ?? order.id)}</h1>
      <p>
        {statusWord(order.state)}. {statusWord(order.payment_state)}. {statusWord(order.fulfillment_state)}.
      </p>
      <table>
        <caption className="visually-hidden">{copy.itemsCaption}</caption>
        <thead>
          <tr>
            <th scope="col">{copy.item}</th>
            <th scope="col">{copy.quantity}</th>
            <th scope="col">{copy.lineTotal}</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((line) => (
            <tr key={`${line.sku}-${line.title}`}>
              <th scope="row">
                {line.title}
                <span className="sku"> {line.sku}</span>
              </th>
              <td>{line.quantity}</td>
              <td>{money(line.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="totals">
        <div>
          <dt>{copy.subtotal}</dt>
          <dd>{money(order.subtotal)}</dd>
        </div>
        <div>
          <dt>{copy.shipping}</dt>
          <dd>{money(order.shipping_total)}</dd>
        </div>
        <div>
          <dt>{copy.tax}</dt>
          <dd>{money(order.tax_total)}</dd>
        </div>
        <div>
          <dt>{copy.total}</dt>
          <dd>{money(order.total)}</dd>
        </div>
      </dl>
      <AddressBlock title={copy.shipTo} address={order.ship_to} />
      <AddressBlock title={copy.billTo} address={order.billing_address} />
    </div>
  );
}
