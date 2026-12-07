import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { convertDraft, createDraft, defaultConvertSteps, deleteDraft } from '../src/draft.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const seriesDefs = [
  { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
  { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
];
const rejectsCode = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: { code?: string }) => error.code === code);

const snapshot = {
  currency: 'USD',
  lines: [
    {
      variant_id: 'v1',
      title: 'Mug',
      sku: 'MUG',
      unit_price: '500',
      quantity: 2,
      line_total: '1000',
      tax_class: 'standard',
      tax_lines: [],
    },
  ],
  subtotal: '1000',
  shipping_total: '0',
  tax_total: '0',
  total: '1000',
  ship_to: { country: 'US' },
  email: 'a@example.test',
  billing_address: { country: 'US' },
  customer_id: null,
};

function setup(
  options: {
    shortStock?: boolean;
    decline?: boolean;
    settings?: Record<string, string>;
    snapshot?: Record<string, unknown>;
  } = {},
) {
  const calls: string[] = [];
  const h = memorySdk({
    plugin: 'orders',
    manifests: [manifest],
    seriesDefs,
    settings: { capture_mode: 'manual', ...options.settings },
    services: {
      cart: { snapshot: () => options.snapshot ?? snapshot },
      inventory: {
        reserve: () => {
          calls.push('reserve');
          if (options.shortStock) throw Object.assign(new Error('short'), { code: 'conflict' });
          return { ok: true };
        },
        release: () => {
          calls.push('release');
          return { ok: true };
        },
        commit: () => {
          calls.push('commit');
          return { ok: true };
        },
      },
    },
    slots: {
      prov: {
        createSession: (input) => {
          if (typeof input.test_mode !== 'boolean') throw Object.assign(new Error('test_mode'), { code: 'bad_input' });
          calls.push('createSession');
          return { session_id: 'ps_1', status: 'created' };
        },
        authorize: () => {
          calls.push('authorize');
          return options.decline
            ? { status: 'declined', code: 'card_declined', redirect_url: null }
            : { status: 'authorized', code: null, redirect_url: null };
        },
      },
    },
  });
  return { h, calls, steps: defaultConvertSteps(h.sdk) };
}
const payment = { provider: 'prov', token: 'tok' };

describe('createDraft', () => {
  test('writes a draft with lines, no number, no reservation, no payment and one change', async () => {
    const { h, calls } = setup();
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    assert.deepEqual([draft.state, draft.payment_state, draft.number], ['draft', 'not_paid', null]);
    assert.equal(h.count('order_lines'), 1);
    assert.equal(h.count('payments'), 0);
    assert.deepEqual(calls, []);
    const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: draft.id } })).items;
    assert.deepEqual(
      changes.map((c) => [c.seq, c.kind]),
      [[1, 'draft_created']],
    );
    assert.equal(h.numbers.issued({ tenant: 't1', store: 's1' }, 'order').length, 0);
  });

  test('the same key twice returns the same draft', async () => {
    const { h } = setup();
    const a = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    const b = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    assert.equal(b.id, a.id);
    assert.equal(h.count('orders'), 1);
    assert.equal(h.count('order_lines'), 1);
  });

  test('stores email_normalized, email_hash and discount columns, and empties when email is absent', async () => {
    const withDiscount = setup({
      snapshot: {
        ...snapshot,
        email: '  Draft.User@Example.COM ',
        discount_total: '250',
        discount_code: 'STAFF25',
      },
    });
    const draft = await createDraft(withDiscount.h.sdk, { cartId: 'c1', key: 'k-disc', actor: 'staff' });
    assert.equal(draft.email_normalized, 'draft.user@example.com');
    assert.equal(draft.email_hash, createHash('sha256').update('draft.user@example.com').digest('hex'));
    assert.equal(draft.discount_total, '250');
    assert.equal(draft.discount_code, 'STAFF25');

    const noEmail = setup({ snapshot: { ...snapshot, email: null } });
    const emptyDraft = await createDraft(noEmail.h.sdk, { cartId: 'c1', key: 'k-empty', actor: 'staff' });
    assert.equal(emptyDraft.email_normalized, '');
    assert.equal(emptyDraft.email_hash, '');
    assert.equal(emptyDraft.discount_total, null);
    assert.equal(emptyDraft.discount_code, null);
  });
});

describe('convertDraft', () => {
  test('moves a draft to open with a number and an authorization row', async () => {
    const { h, calls, steps } = setup({ settings: { capture_mode: 'manual' } });
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    const result = await convertDraft(h.sdk, steps, {
      orderId: draft.id,
      key: 'k2',
      payment,
      actor: 'staff',
    });
    assert.deepEqual([result.order.state, result.order.payment_state], ['open', 'authorized']);
    assert.equal(result.order.number, 'TEST-000001');
    assert.equal(result.order.series, 'order_test');
    assert.deepEqual(calls, ['reserve', 'createSession', 'authorize', 'commit']);
    const rows = (await h.sdk.data.list({ table: 'payments', where: { order_id: draft.id } })).items;
    assert.deepEqual(
      rows.map((r) => [r.kind, r.status, r.amount]),
      [['authorization', 'succeeded', '1000']],
    );
    const kinds = (
      await h.sdk.data.list({ table: 'order_changes', where: { order_id: draft.id }, order_by: { column: 'seq' } })
    ).items.map((c) => c.kind);
    assert.deepEqual(kinds, ['draft_created', 'convert']);
    assert.ok(h.emitted.some((e) => e.name === 'order.placed'));
  });

  test('a short stock line is conflict, the draft stays and nothing is issued or authorized', async () => {
    const { h, calls, steps } = setup({ shortStock: true });
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    await rejectsCode(
      convertDraft(h.sdk, steps, { orderId: draft.id, key: 'k2', payment, actor: 'staff' }),
      'conflict',
    );
    assert.equal((await h.sdk.data.get({ table: 'orders', id: draft.id })).state, 'draft');
    assert.deepEqual(calls, ['reserve']);
    assert.equal(h.numbers.issued({ tenant: 't1', store: 's1' }, 'order_test').length, 0);
  });

  test('a declined payment releases the hold and leaves the draft', async () => {
    const { h, calls, steps } = setup({ decline: true });
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    await rejectsCode(
      convertDraft(h.sdk, steps, { orderId: draft.id, key: 'k2', payment, actor: 'staff' }),
      'conflict',
    );
    assert.equal((await h.sdk.data.get({ table: 'orders', id: draft.id })).state, 'draft');
    assert.ok(calls.includes('release'));
    assert.equal(h.count('payments'), 0);
  });

  test('converting an order that is not a draft is conflict', async () => {
    const { h, steps } = setup();
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    await convertDraft(h.sdk, steps, { orderId: draft.id, key: 'k2', payment, actor: 'staff' });
    await rejectsCode(
      convertDraft(h.sdk, steps, { orderId: draft.id, key: 'other', payment, actor: 'staff' }),
      'conflict',
    );
  });

  test('the same key twice returns the same order and calls nothing again', async () => {
    const { h, calls, steps } = setup();
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    const first = await convertDraft(h.sdk, steps, {
      orderId: draft.id,
      key: 'k2',
      payment,
      actor: 'staff',
    });
    const seen = calls.length;
    const again = await convertDraft(h.sdk, steps, {
      orderId: draft.id,
      key: 'k2',
      payment,
      actor: 'staff',
    });
    assert.equal(again.order.id, first.order.id);
    assert.equal(again.order.number, first.order.number);
    assert.equal(h.emitted.filter((e) => e.name === 'order.placed').length, 1);
    assert.deepEqual(
      calls.slice(seen).filter((c) => c !== 'commit'),
      [],
    );
    assert.equal(h.count('payments'), 1);
  });
});

describe('deleteDraft', () => {
  test('removes a draft and its rows', async () => {
    const { h } = setup();
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    await deleteDraft(h.sdk, { id: draft.id });
    assert.deepEqual([h.count('orders'), h.count('order_lines'), h.count('order_changes')], [0, 0, 0]);
  });

  test('any other state is conflict and deletes nothing', async () => {
    const { h, steps } = setup();
    const draft = await createDraft(h.sdk, { cartId: 'c1', key: 'k1', actor: 'staff' });
    await convertDraft(h.sdk, steps, { orderId: draft.id, key: 'k2', payment, actor: 'staff' });
    await rejectsCode(deleteDraft(h.sdk, { id: draft.id }), 'conflict');
    assert.equal(h.count('orders'), 1);
  });
});
