import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { backfillEmailNormalized, onErasureRequested } from '../src/privacy.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));

function harness() {
  return memorySdk({ plugin: 'orders', manifests: [manifest] });
}

async function seedLegacyOrder(h: ReturnType<typeof memorySdk>, overrides: Record<string, unknown> = {}) {
  return h.seed('orders', {
    series: 'order_test',
    number: `TEST-${String(Math.floor(Math.random() * 900000) + 100000)}`,
    currency: 'USD',
    state: 'open',
    payment_state: 'captured',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    subtotal: '1000',
    shipping_total: '500',
    tax_total: '100',
    total: '1600',
    attempt_id: `att_${Math.random().toString(36).slice(2)}`,
    placed_at: '2030-01-01T00:00:00.000Z',
    customer_id: null,
    email: null,
    email_normalized: null,
    email_hash: null,
    discount_total: null,
    discount_code: null,
    ship_to: { first_name: 'Ada', last_name: 'Lovelace', line1: '10 Downing St', city: 'London', country: 'GB' },
    billing_address: { line1: '10 Downing St', country: 'GB' },
    ...overrides,
  });
}

describe('backfill_email_normalized', () => {
  it('fills up to 100 legacy null rows per tick and leaves empty or filled rows alone', async () => {
    const h = harness();
    for (let i = 0; i < 149; i += 1) {
      await seedLegacyOrder(h, { email: `User${i}@Example.test` });
    }
    const noEmail = await seedLegacyOrder(h, { email: null });
    const alreadyFilled = await seedLegacyOrder(h, {
      email: 'already@example.test',
      email_normalized: 'already@example.test',
      email_hash: createHash('sha256').update('already@example.test').digest('hex'),
    });

    h.orderWrites.length = 0;
    const first = await backfillEmailNormalized(h.sdk);
    assert.deepEqual(first, { updated: 100 });
    const writes = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.ok(writes.length === 100 && writes.every((w) => w.via === 'applyOrderChange'));

    const second = await backfillEmailNormalized(h.sdk);
    assert.deepEqual(second, { updated: 50 });

    const third = await backfillEmailNormalized(h.sdk);
    assert.deepEqual(third, { updated: 0 });

    const freshEmpty = await h.sdk.data.get({ table: 'orders', id: noEmail.id });
    assert.equal(freshEmpty.email_normalized, '');
    assert.equal(freshEmpty.email_hash, '');

    const freshAlready = await h.sdk.data.get({ table: 'orders', id: alreadyFilled.id });
    assert.equal(freshAlready.version, 1);

    const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: noEmail.id } })).items;
    assert.equal(changes.length, 1);
    assert.equal(changes[0].kind, 'contact_index');
  });
});

describe('onErasureRequested', () => {
  it('anonymizes customer orders and email_hash-matched guest orders idempotently without personal summaries', async () => {
    const h = harness();
    const targetEmail = 'ada@example.test';
    const targetHash = createHash('sha256').update(targetEmail).digest('hex');
    const otherHash = createHash('sha256').update('other@example.test').digest('hex');

    const custOrder = await seedLegacyOrder(h, {
      customer_id: 'c1',
      email: targetEmail,
      email_normalized: targetEmail,
      email_hash: targetHash,
    });
    const guestSameHash = await seedLegacyOrder(h, {
      customer_id: null,
      email: 'Ada@Example.test',
      email_normalized: targetEmail,
      email_hash: targetHash,
    });
    const guestOtherHash = await seedLegacyOrder(h, {
      customer_id: null,
      email: 'other@example.test',
      email_normalized: 'other@example.test',
      email_hash: otherHash,
    });

    h.orderWrites.length = 0;
    await onErasureRequested(h.sdk, { request_id: 'req-1', customer_id: 'c1', email_hash: targetHash });
    const writes = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.ok(writes.length === 2 && writes.every((w) => w.via === 'applyOrderChange'));

    await onErasureRequested(h.sdk, { request_id: 'req-1', customer_id: 'c1', email_hash: targetHash });
    const writesAfterRepeat = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.equal(writesAfterRepeat.length, 2);

    for (const id of [custOrder.id, guestSameHash.id]) {
      const row = await h.sdk.data.get({ table: 'orders', id });
      assert.equal(row.email, null);
      assert.equal(row.email_normalized, '');
      assert.equal(row.email_hash, '');
      assert.equal(row.billing_address, null);
      assert.deepEqual(row.ship_to, { country: 'GB', anonymized: true });

      const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: id } })).items;
      assert.equal(changes.length, 1);
      assert.equal(changes[0].kind, 'contact_anonymized');
      assert.ok(!JSON.stringify(changes[0].summary).includes('ada'));
      assert.ok(!JSON.stringify(changes[0].summary).includes('Downing'));
    }

    const untouched = await h.sdk.data.get({ table: 'orders', id: guestOtherHash.id });
    assert.equal(untouched.email, 'other@example.test');
    assert.equal(untouched.email_hash, otherHash);

    const tick = await backfillEmailNormalized(h.sdk);
    assert.deepEqual(tick, { updated: 0 });

    const completions = h.emitted.filter((e) => e.name === 'privacy.erasure_completed');
    assert.equal(completions.length, 2);
    assert.deepEqual(completions.at(-1)?.payload, { request_id: 'req-1', plugin: 'orders' });
  });

  it('anonymizes only customer orders when email_hash is omitted or malformed', async () => {
    const h = harness();
    const custOrder = await seedLegacyOrder(h, { customer_id: 'c2', email: 'c2@example.test' });
    const guestOrder = await seedLegacyOrder(h, {
      customer_id: null,
      email: 'g@example.test',
      email_normalized: 'g@example.test',
      email_hash: createHash('sha256').update('g@example.test').digest('hex'),
    });

    await onErasureRequested(h.sdk, { request_id: 'req-2', customer_id: 'c2', email_hash: 'not-a-hash' });
    const freshCust = await h.sdk.data.get({ table: 'orders', id: custOrder.id });
    assert.equal(freshCust.email, null);
    assert.deepEqual(freshCust.ship_to, { country: 'GB', anonymized: true });

    const freshGuest = await h.sdk.data.get({ table: 'orders', id: guestOrder.id });
    assert.equal(freshGuest.email, 'g@example.test');
  });
});
