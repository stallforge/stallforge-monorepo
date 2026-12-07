// Staff-created orders before payment. A draft holds the priced snapshot and nothing else: no number, no
// reservation, no payment row. Converting runs the same steps as checkout (reserve, authorize, allocate,
// write, commit, emit) and moves the order from draft to open through the transition check.
import { emailHashOf, normalizeEmail } from './email.ts';
import { allocateOrderNumber, pickMode, readMode, type StoreMode } from './numbering.ts';
import { captureAfterPlacement, placementPlan, readCaptureMode, sessionInput, tenderKey } from './payments.ts';
import {
  applyOrderChange,
  fail,
  initialChange,
  listAll,
  type OrdersSdk,
  placementStates,
  type Row,
} from './transitions.ts';

export type ConvertSteps = {
  reserve(input: { attemptId: string; lines: Row[] }): Promise<void>;
  release(attemptId: string): Promise<void>;
  authorize(input: {
    order: Row;
    attemptId: string;
    payment: { provider: string; token: string };
  }): Promise<{ provider: string; provider_ref: string; status: string }>;
  commit(attemptId: string): Promise<void>;
};

export function defaultConvertSteps(sdk: OrdersSdk): ConvertSteps {
  return {
    async reserve({ attemptId, lines }) {
      await sdk.plugins.call({
        plugin: 'inventory',
        service: 'reserve',
        input: {
          attempt_id: attemptId,
          kind: 'checkout',
          lines: lines.map((line) => ({ variant_id: String(line.variant_id), quantity: Number(line.quantity) })),
        },
      });
    },
    async release(attemptId) {
      await sdk.plugins.call({ plugin: 'inventory', service: 'release', input: { attempt_id: attemptId } });
    },
    async authorize({ order, attemptId, payment }) {
      const session = (await sdk.slots.call({
        slot: 'payment',
        provider: payment.provider,
        handler: 'createSession',
        input: sessionInput({
          orderId: tenderKey(attemptId, 0),
          amount: String(order.total),
          currency: String(order.currency),
          mode: order.is_test === true ? 'test' : 'live',
          captureMode: await readCaptureMode(sdk),
        }),
      })) as { session_id: string };
      const answer = (await sdk.slots.call({
        slot: 'payment',
        provider: payment.provider,
        handler: 'authorize',
        input: { session_id: session.session_id, token: payment.token },
      })) as { status: string };
      void attemptId;
      return { provider: payment.provider, provider_ref: session.session_id, status: answer.status };
    },
    async commit(attemptId) {
      await sdk.plugins.call({ plugin: 'inventory', service: 'commit', input: { attempt_id: attemptId } });
    },
  };
}

type Snapshot = {
  currency: string;
  lines: Record<string, unknown>[];
  subtotal: string;
  shipping_total?: string;
  shipping?: string;
  tax_total?: string;
  tax?: string;
  total: string;
  ship_to: unknown;
  email?: string | null;
  billing_address?: unknown;
  customer_id?: string | null;
  discount_total?: string | null;
  discount_code?: string | null;
};

async function orderColumns(
  sdk: OrdersSdk,
  snap: Snapshot,
  attemptId: string,
  mode: StoreMode,
): Promise<Record<string, unknown>> {
  const emailNormalized = normalizeEmail(snap.email);
  return {
    ...placementStates({ authorization: 'draft' }),
    currency: snap.currency,
    subtotal: snap.subtotal,
    shipping_total: snap.shipping_total ?? snap.shipping ?? '0',
    tax_total: snap.tax_total ?? snap.tax ?? '0',
    discount_total: snap.discount_total ?? null,
    discount_code: snap.discount_code ?? null,
    total: snap.total,
    ship_to: snap.ship_to,
    exchange_rate: '1',
    snapshot_version: 1,
    attempt_id: attemptId,
    placed_at: null,
    number: null,
    series: null,
    is_test: mode === 'test',
    email: snap.email ?? null,
    email_normalized: emailNormalized,
    email_hash: await emailHashOf(sdk, emailNormalized),
    billing_address: snap.billing_address ?? null,
    customer_id: snap.customer_id ?? null,
  };
}

const lineColumns = (orderId: string, currency: string, line: Record<string, unknown>) => ({
  order_id: orderId,
  variant_id: line.variant_id,
  title: line.title,
  sku: line.sku,
  unit_price: line.unit_price,
  quantity: line.quantity,
  line_total: line.line_total,
  tax_class: line.tax_class ?? null,
  tax_lines: line.tax_lines ?? [],
  currency,
});

export async function createDraft(
  sdk: OrdersSdk,
  input: { cartId: string; key: string; actor: string; now?: string },
): Promise<Row> {
  if (typeof input.cartId !== 'string' || input.cartId === '') throw fail('bad_input', 'cart_id is required');
  const at = input.now ?? new Date().toISOString();
  const snap = (await sdk.plugins.call({
    plugin: 'cart',
    service: 'snapshot',
    input: { cart_id: input.cartId },
  })) as unknown as Snapshot;
  const attemptId = `draft:${input.key}`;
  const claim = await sdk.data.insert_if_absent({
    table: 'orders',
    key: ['attempt_id'],
    row: await orderColumns(sdk, snap, attemptId, await readMode(sdk)),
  });
  const order = claim.row;
  // Order first, then the draft_created change, then lines — child rows cannot join the order insert.
  const changes = await sdk.data.list({ table: 'order_changes', where: { order_id: order.id }, limit: 1 });
  if (changes.items.length === 0) {
    await sdk.data.insert(initialChange(order.id, 'draft_created', at, input.actor));
    const lines = snap.lines ?? [];
    for (let atLine = 0; atLine < lines.length; atLine += 50) {
      await sdk.data.batch({
        operations: lines.slice(atLine, atLine + 50).map((line) => ({
          op: 'insert',
          table: 'order_lines',
          row: lineColumns(String(order.id), snap.currency, line),
        })),
      });
    }
  }
  return order;
}

export async function convertDraft(
  sdk: OrdersSdk,
  steps: ConvertSteps,
  input: {
    orderId: string;
    key: string;
    payment: { provider: string; token: string };
    actor: string;
    now?: string;
  },
): Promise<{ order: Row; replayed: boolean }> {
  const attemptId = input.key;
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  const found = (await sdk.data.list({ table: 'checkout_attempts', where: { attempt_id: attemptId }, limit: 1 }))
    .items[0];

  if (found && found.state === 'placed' && found.order_id === order.id) {
    await finalize(sdk, steps, found as Row, order);
    return { order: await sdk.data.get({ table: 'orders', id: order.id }), replayed: true };
  }
  if (order.state !== 'draft') throw fail('conflict', `order is ${String(order.state)}, only a draft can be converted`);

  const mode = await pickMode(sdk, { is_test: order.is_test });
  const claim = await sdk.data.insert_if_absent({
    table: 'checkout_attempts',
    key: ['attempt_id'],
    row: {
      attempt_id: attemptId,
      state: 'started',
      order_id: order.id,
      committed: false,
      emitted: false,
      error_code: null,
      is_test: mode === 'test',
    },
  });
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });

  await steps.reserve({ attemptId, lines });
  let auth: { provider: string; provider_ref: string; status: string };
  try {
    auth = await steps.authorize({ order, attemptId, payment: input.payment });
    if (auth.status !== 'authorized' && auth.status !== 'captured') {
      throw fail('conflict', `the payment answered ${auth.status}`);
    }
  } catch (error) {
    await steps.release(attemptId).catch(() => null);
    await sdk.data
      .update({
        table: 'checkout_attempts',
        id: claim.row.id,
        patch: { state: 'failed', error_code: (error as { code?: string }).code ?? 'internal_error' },
        expected_version: claim.row.version,
      })
      .catch(() => null);
    throw error;
  }
  const plan = placementPlan(auth.status);
  const issued = await allocateOrderNumber(sdk, { attemptId, mode });
  const at = input.now ?? new Date().toISOString();
  const ledger: Record<string, unknown>[] = [
    {
      op: 'insert',
      table: 'payments',
      row: {
        order_id: order.id,
        attempt_id: attemptId,
        tender: 0,
        provider: auth.provider,
        kind: 'authorization',
        amount: String(order.total),
        status: plan.authorizationStatus === 'succeeded' ? 'succeeded' : 'pending',
        provider_ref: auth.provider_ref,
        op_key: `auth:${tenderKey(attemptId, 0)}`,
      },
    },
  ];
  if (auth.status === 'captured') {
    ledger.push({
      op: 'insert',
      table: 'payments',
      row: {
        order_id: order.id,
        attempt_id: attemptId,
        tender: 0,
        provider: auth.provider,
        kind: 'capture',
        amount: String(order.total),
        status: 'succeeded',
        provider_ref: auth.provider_ref,
        op_key: `capture:${tenderKey(attemptId, 0)}`,
      },
    });
  }
  await applyOrderChange(sdk, {
    order,
    patch: { number: issued.number, series: issued.series, is_test: issued.is_test, placed_at: at },
    transitions: [
      { dimension: 'order', to: 'open' },
      { dimension: 'payment', to: auth.status === 'captured' ? 'captured' : 'authorized' },
    ],
    kind: 'convert',
    summary: { attempt_id: attemptId },
    actor: input.actor,
    now: at,
    extraOps: [
      ...ledger,
      {
        op: 'update',
        table: 'checkout_attempts',
        id: claim.row.id,
        patch: { state: 'placed' },
        expected_version: claim.row.version,
      },
    ],
  });
  const placed = (await sdk.data.list({ table: 'checkout_attempts', where: { attempt_id: attemptId }, limit: 1 }))
    .items[0] as Row;
  await finalize(sdk, steps, placed, order);
  return { order: await sdk.data.get({ table: 'orders', id: order.id }), replayed: false };
}

async function finalize(sdk: OrdersSdk, steps: ConvertSteps, attempt: Row, order: Row): Promise<void> {
  let row = attempt;
  if (row.committed !== true) {
    await steps.commit(String(row.attempt_id));
    row = await sdk.data.update({
      table: 'checkout_attempts',
      id: row.id,
      patch: { committed: true },
      expected_version: row.version,
    });
  }
  if (row.emitted !== true) {
    await sdk.events.emit('order.placed', { order_id: order.id });
    row = await sdk.data.update({
      table: 'checkout_attempts',
      id: row.id,
      patch: { emitted: true },
      expected_version: row.version,
    });
    await captureAfterPlacement(sdk, { orderId: String(order.id), attemptId: String(row.attempt_id) });
  }
}

const DELETE_BATCH = 50;

/** Only a draft can be deleted. Its rows go with it. */
export async function deleteDraft(sdk: OrdersSdk, input: { id: string }): Promise<{ deleted: true }> {
  const order = await sdk.data.get({ table: 'orders', id: input.id });
  if (order.state !== 'draft') throw fail('conflict', 'only a draft can be deleted');
  const children: { table: string; id: string }[] = [];
  for (const table of ['order_lines', 'order_changes', 'order_transitions']) {
    for (const row of await listAll(sdk, { table, where: { order_id: order.id } })) {
      children.push({ table, id: String(row.id) });
    }
  }
  for (let at = 0; at < children.length; at += DELETE_BATCH) {
    await sdk.data.batch({
      operations: children.slice(at, at + DELETE_BATCH).map((c) => ({ op: 'delete', ...c })),
    });
  }
  await sdk.data.batch({
    operations: [{ op: 'delete', table: 'orders', id: order.id, expected_version: order.version }],
    preconditions: [{ kind: 'version_is', table: 'orders', id: order.id, version: order.version }],
  });
  return { deleted: true };
}
