import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { callsFor } from './support/orders-stub/src/index.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stubDir = path.join(root, 'test/support/orders-stub');

type AuditEntry = { plugin: string; action: string; outcome: string; details: unknown };

export type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
};

export async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as Host;
  try {
    const stub = await host.load(stubDir);
    assert.equal(stub.state, 'active', stub.errors.join('; '));
    const loaded = await host.load(root);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

export async function seedOrder(
  host: Host,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; lineId: string }> {
  const lineId = typeof overrides.line_id === 'string' ? overrides.line_id : 'line_1';
  const result = (await host.callHandler('orders', 'seedOrder', {
    id: overrides.id ?? `ord_${Math.random().toString(36).slice(2, 10)}`,
    state: overrides.state ?? 'open',
    payment_state: overrides.payment_state ?? 'authorized',
    fulfillment_state: overrides.fulfillment_state ?? 'unfulfilled',
    currency: overrides.currency ?? 'USD',
    customer_id: overrides.customer_id ?? null,
    email_hash: overrides.email_hash ?? null,
    lines: overrides.lines ?? [
      { id: lineId, variant_id: 'var_1', sku: 'SKU-1', title: 'Widget', quantity: overrides.quantity ?? 5 },
    ],
    changes: overrides.changes ?? [],
    change_count: overrides.change_count ?? 0,
    errors: overrides.errors ?? null,
    cancel_result: overrides.cancel_result ?? null,
    refund_result: overrides.refund_result ?? null,
    contact_result: overrides.contact_result ?? null,
  })) as { id: string };
  return { id: result.id, lineId };
}

export const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  host.callRoute('fulfillment-records', {
    method,
    path: pathName,
    params,
    query: {},
    headers,
    body,
  });

export async function createPending(host: Host, orderId: string, lineId: string, quantity: number, key: string) {
  const created = await route(
    host,
    'POST',
    `/orders/${orderId}/fulfillments`,
    { items: [{ order_line_id: lineId, quantity }] },
    { order_id: orderId },
    { 'idempotency-key': key },
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { id: string; status: string };
}

export { callsFor, root };
