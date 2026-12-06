import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, publicCheckoutBody, textOf } from './checkout.ts';

export const LOOKUP_LATENCY_MS = 250;
export const DUMMY_LOOKUP_EMAIL = 'lookup-dummy@invalid.example';
export const LOOKUP_NOT_FOUND_MESSAGE = 'order was not found';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

/** Sleeps until `floorMs` have passed since `startedAt` (Date.now() mark). */
export async function padLookupLatency(startedAt: number, floorMs = LOOKUP_LATENCY_MS): Promise<void> {
  const remaining = floorMs - (Date.now() - startedAt);
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

function notFound(): never {
  throw fail('not_found', LOOKUP_NOT_FOUND_MESSAGE);
}

/**
 * Guest order lookup: always one email compare (against a dummy when no row),
 * same 404 body for unknown number and wrong email, latency floor from entry.
 */
export async function lookupOrder(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const startedAt = Date.now();
  try {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    for (const key of Object.keys(body)) {
      if (!['number', 'email'].includes(key)) throw fail('bad_input', `body must not include ${key}`);
    }
    const number = textOf(body.number, 'number');
    const email = textOf(body.email, 'email');

    const listed = await ctx.sdk.data.list({
      table: 'orders',
      where: { number },
      limit: 2,
    });
    const order = (listed.items[0] as Row | undefined) ?? null;

    const compareAgainst =
      order !== null && typeof order.email === 'string' && order.email !== ''
        ? String(order.email)
        : DUMMY_LOOKUP_EMAIL;

    const match = (await ctx.sdk.plugins.call({
      plugin: 'customers',
      service: 'match_email',
      input: { a: email, b: compareAgainst },
    })) as { matched?: boolean };

    if (order === null || match.matched !== true) notFound();

    return publicCheckoutBody({
      status: 200,
      body: {
        id: order.id,
        number: order.number,
        state: order.state,
        payment_state: order.payment_state,
        currency: order.currency,
        subtotal: order.subtotal,
        shipping_total: order.shipping_total,
        tax_total: order.tax_total,
        total: order.total,
      },
    });
  } finally {
    await padLookupLatency(startedAt);
  }
}
