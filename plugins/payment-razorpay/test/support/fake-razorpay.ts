// A fake Razorpay API for tests, used as the host's fetchImpl. It answers from the documented shapes in
// test/fixtures/razorpay-shapes.json, enforces the documented rules the plugin relies on (JSON integer amounts,
// unique receipts, capture only from authorized, refunds only up to the captured amount, X-Refund-Idempotency),
// and records every request. An unexpected request fails the test with a thrown error.
import { createHmac } from 'node:crypto';
import shapes from '../fixtures/razorpay-shapes.json' with { type: 'json' };

export const FAKE = {
  keyId: 'rzp_test_fakeKeyId0001',
  liveKeyId: 'rzp_live_fakeKeyId0001',
  keySecret: 'fake-key-secret-for-tests-only-0001',
  webhookSecret: 'fake-webhook-secret-for-tests-only-0001',
  apiBasic: Buffer.from('rzp_test_fakeKeyId0001:fake-key-secret-for-tests-only-0001').toString('base64'),
};

export const sign = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');
export const checkoutSignature = (orderId: string, paymentId: string) =>
  sign(FAKE.keySecret, `${orderId}|${paymentId}`);

type Json = Record<string, unknown>;
export type Sent = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: string | undefined;
};
type Payment = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  amount_refunded: number;
  captured: boolean;
};
type Fault = { method: string; path: RegExp; mode: 'lose-answer' | 'before' | 'status'; status?: number; body?: Json };

const error = (status: number, description: string) => ({
  status,
  body: { error: { code: 'BAD_REQUEST_ERROR', description } },
});
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{10,}$/;

export function createFakeRazorpay() {
  const sent: Sent[] = [];
  const orders = new Map<string, Json>();
  const payments = new Map<string, Payment>();
  const refundsByKey = new Map<string, { body: string; refund: Json }>();
  const faults: Fault[] = [];
  let counter = 0;
  const nextId = (prefix: string) => {
    counter += 1;
    return `${prefix}_fake${String(counter).padStart(10, '0')}`;
  };

  function reset() {
    sent.length = 0;
    orders.clear();
    payments.clear();
    refundsByKey.clear();
    faults.length = 0;
  }

  // A payment the shopper made on an order in Checkout (or one an attacker made elsewhere).
  function pay(orderId: string, extra: Partial<Payment> = {}): Payment {
    const order = orders.get(orderId);
    const payment: Payment = {
      ...structuredClone(shapes.payment_authorized),
      id: nextId('pay'),
      order_id: orderId,
      amount: Number(order?.amount ?? shapes.payment_authorized.amount),
      currency: String(order?.currency ?? 'INR'),
      ...extra,
    };
    payments.set(payment.id, payment);
    return payment;
  }

  function seedOrder(receipt: string): Json {
    const order = { ...structuredClone(shapes.order), id: nextId('order'), receipt };
    orders.set(String(order.id), order);
    return order;
  }

  function integerAmount(body: Json): number | null {
    const amount = body.amount;
    return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 ? amount : null;
  }

  function route(method: string, path: string, headers: Record<string, string>, raw: string | undefined) {
    if (headers.authorization !== `Basic ${FAKE.apiBasic}`) return error(401, 'Authentication failed');
    let body: Json = {};
    if (raw !== undefined) {
      if (headers['content-type'] !== 'application/json') return error(400, 'The request body must be JSON.');
      body = JSON.parse(raw) as Json;
    }
    if (method === 'POST' && path === '/v1/orders') {
      const amount = integerAmount(body);
      if (amount === null) return error(400, 'The amount must be an integer.');
      const receipt = String(body.receipt ?? '');
      if (receipt.length > 40) return error(400, 'receipt: the length must be no more than 40.');
      if ([...orders.values()].some((order) => order.receipt === receipt)) {
        return error(400, 'Duplicate request. This request has already been processed.');
      }
      const order = { ...structuredClone(shapes.order), id: nextId('order'), amount, amount_due: amount, receipt };
      order.currency = String(body.currency);
      orders.set(String(order.id), order);
      return { status: 200, body: order };
    }
    const fetchMatch = /^\/v1\/payments\/([A-Za-z0-9_]+)$/.exec(path);
    if (method === 'GET' && fetchMatch) {
      const payment = payments.get(fetchMatch[1] ?? '');
      return payment ? { status: 200, body: payment } : error(404, 'The id provided does not exist');
    }
    const captureMatch = /^\/v1\/payments\/([A-Za-z0-9_]+)\/capture$/.exec(path);
    if (method === 'POST' && captureMatch) {
      const payment = payments.get(captureMatch[1] ?? '');
      if (!payment) return error(404, 'The id provided does not exist');
      const amount = integerAmount(body);
      if (amount === null) return error(400, 'The amount must be an integer.');
      if (payment.status !== 'authorized') return error(400, 'Payment is not in authorized state.');
      if (amount !== payment.amount) return error(400, 'Capture amount must be equal to the amount authorized.');
      if (body.currency !== payment.currency) return error(400, 'Currency should be same as payment currency.');
      payment.status = 'captured';
      payment.captured = true;
      return { status: 200, body: payment };
    }
    const refundMatch = /^\/v1\/payments\/([A-Za-z0-9_]+)\/refund$/.exec(path);
    if (method === 'POST' && refundMatch) {
      const key = headers['x-refund-idempotency'];
      if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
        return error(400, 'The idempotency key must be at least 10 characters long.');
      }
      if (key !== undefined) {
        const seen = refundsByKey.get(key);
        if (seen && seen.body !== raw)
          return error(400, 'Different request with the same idempotency key has already been processed.');
        if (seen) return { status: 200, body: seen.refund };
      }
      const payment = payments.get(refundMatch[1] ?? '');
      if (!payment) return error(404, 'The id provided does not exist');
      const amount = integerAmount(body);
      if (amount === null) return error(400, 'The amount must be an integer.');
      if (payment.status !== 'captured' && payment.status !== 'refunded') {
        return error(400, 'The payment has not been captured.');
      }
      if (amount > payment.amount - payment.amount_refunded) {
        return error(400, 'The refund amount provided is greater than amount captured.');
      }
      payment.amount_refunded += amount;
      if (payment.amount_refunded === payment.amount) payment.status = 'refunded';
      const refund = { ...structuredClone(shapes.refund), id: nextId('rfnd'), amount, payment_id: payment.id };
      if (key !== undefined) refundsByKey.set(key, { body: raw ?? '', refund });
      return { status: 200, body: refund };
    }
    throw new Error(`unexpected Razorpay request ${method} ${path}`);
  }

  async function fetchImpl(url: URL, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? init.body : undefined;
    const request: Sent = { method, url: String(url), path: url.pathname, headers, body };
    sent.push(request);
    const fault = faults.find((item) => item.method === method && item.path.test(url.pathname));
    if (fault) faults.splice(faults.indexOf(fault), 1);
    if (fault?.mode === 'before') throw new TypeError('fetch failed');
    if (fault?.mode === 'status') {
      return new Response(JSON.stringify(fault.body ?? {}), { status: fault.status ?? 500 });
    }
    if (url.hostname !== 'api.razorpay.com') throw new Error(`unexpected host ${url.hostname}`);
    const answer = route(method, url.pathname, headers, body);
    if (fault?.mode === 'lose-answer') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  }

  return {
    fetchImpl,
    sent,
    orders,
    payments,
    reset,
    pay,
    seedOrder,
    // The next matching request fails: before Razorpay sees it, after Razorpay acted but the answer is lost, or
    // with the given HTTP status and body.
    fault(method: string, path: RegExp, mode: Fault['mode'], answer: { status?: number; body?: Json } = {}) {
      faults.push({ method, path, mode, ...answer });
    },
    to(method: string, path: RegExp) {
      return sent.filter((item) => item.method === method && path.test(item.path));
    },
    lastOrder(): Json {
      const list = [...orders.values()];
      const last = list[list.length - 1];
      if (last === undefined) throw new Error('no order was created');
      return last;
    },
  };
}

export type FakeRazorpay = ReturnType<typeof createFakeRazorpay>;
