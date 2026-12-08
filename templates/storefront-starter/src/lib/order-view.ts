export type PublicOrder = {
  id: string;
  number: string;
  state: string;
  payment_state: string;
  currency: string;
  subtotal: string;
  shipping_total: string;
  tax_total: string;
  total: string;
};

export type OrderView = {
  number: string;
  statusWords: { order: string; payment: string };
  totals: Array<{ label: 'Subtotal' | 'Shipping' | 'Tax' | 'Total'; amount: string }>;
  currency: string;
};

const WORDS: Record<string, string> = {
  placed: 'Placed',
  paid: 'Paid',
  authorized: 'Payment authorized',
  captured: 'Paid',
  unpaid: 'Awaiting payment',
  refunded: 'Refunded',
  canceled: 'Canceled',
};
const say = (value: string) => WORDS[value] ?? value.replaceAll('_', ' ');

export function orderView(order: PublicOrder): OrderView {
  return {
    number: order.number,
    currency: order.currency,
    statusWords: { order: say(order.state), payment: say(order.payment_state) },
    totals: [
      { label: 'Subtotal', amount: order.subtotal },
      { label: 'Shipping', amount: order.shipping_total },
      { label: 'Tax', amount: order.tax_total },
      { label: 'Total', amount: order.total },
    ],
  };
}

export const LAST_ORDER_COOKIE = 'last_order';

export function readLastOrder(value: string | undefined): { number: string; email: string } | null {
  if (value === undefined) return null;
  const [number, email, ...rest] = value.split(':');
  if (rest.length > 0 || number === undefined || email === undefined) return null;
  try {
    const decoded = { number: decodeURIComponent(number), email: decodeURIComponent(email) };
    return decoded.number !== '' && decoded.email !== '' ? decoded : null;
  } catch {
    return null;
  }
}

export function readPublicOrder(body: unknown): PublicOrder | null {
  if (body === null || typeof body !== 'object') return null;
  const value = body as Record<string, unknown>;
  const number = value.number;
  if (typeof number !== 'string' || number === '') return null;
  const fields = [
    'id',
    'state',
    'payment_state',
    'currency',
    'subtotal',
    'shipping_total',
    'tax_total',
    'total',
  ] as const;
  for (const name of fields) {
    if (typeof value[name] !== 'string') return null;
  }
  return {
    id: value.id as string,
    number,
    state: value.state as string,
    payment_state: value.payment_state as string,
    currency: value.currency as string,
    subtotal: value.subtotal as string,
    shipping_total: value.shipping_total as string,
    tax_total: value.tax_total as string,
    total: value.total as string,
  };
}
