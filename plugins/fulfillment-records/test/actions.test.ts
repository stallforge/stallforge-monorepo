import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { callsFor, createPending, root, route, seedOrder, withHost } from './helpers.ts';

test('cancel order with no active fulfillment calls cancel_order, audits without reason text, emits, keeps hold', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1 });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/cancel`,
      { reason: 'customer asked' },
      { order_id: id },
      { 'idempotency-key': 'cancel-1' },
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal((result.body as { canceled?: boolean }).canceled, true);
    const cancelCalls = callsFor(id).filter((call) => call.service === 'cancel_order');
    assert.equal(cancelCalls.length, 1);
    const cancelInput = (cancelCalls[0]?.input ?? {}) as Record<string, unknown>;
    assert.deepEqual(Object.keys(cancelInput).sort(), ['actor', 'order_id', 'reason']);
    assert.equal(cancelInput.reason, 'customer asked');
    assert.ok(host.emitted().some((event) => event.name === 'order.canceled'));
    const audits = host.audit().filter((entry) => entry.action === 'fulfillments.order_canceled');
    assert.equal(audits.length, 1);
    const cancelEnvelope = (audits[0]?.details ?? {}) as { details?: Record<string, unknown> };
    const cancelDetails = cancelEnvelope.details ?? {};
    assert.equal(cancelDetails.has_reason, true);
    assert.equal(JSON.stringify(cancelDetails).includes('customer asked'), false);

    const blocked = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: 'line_1', quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'after-cancel' },
    );
    assert.equal(blocked.status, 409);
  });
});

test('cancel with pending or shipped fulfillment is fulfillments_active, hold released, cancel_order never called', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 2 });
    const fulfillment = await createPending(host, id, lineId, 1, 'active-ful');
    const result = await route(
      host,
      'POST',
      `/orders/${id}/cancel`,
      {},
      { order_id: id },
      { 'idempotency-key': 'cancel-active' },
    );
    assert.equal(result.status, 409);
    assert.equal(
      (result.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'fulfillments_active',
    );
    assert.equal(callsFor(id).filter((call) => call.service === 'cancel_order').length, 0);

    const after = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'after-hold-release' },
    );
    assert.equal(after.status, 201, JSON.stringify(after.body));
    assert.ok(fulfillment.id);
  });
});

test('cancel_order conflict releases hold so fulfillments work again', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, {
      quantity: 1,
      errors: {
        cancel_order: { code: 'conflict', message: 'not cancelable', details: { reason: 'not_cancelable' } },
      },
    });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/cancel`,
      {},
      { order_id: id },
      { 'idempotency-key': 'cancel-fail' },
    );
    assert.equal(result.status, 409);
    assert.equal(
      (result.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'not_cancelable',
    );
    const retry = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'after-fail' },
    );
    assert.equal(retry.status, 201);
  });
});

test('cancel on already canceled order answers 200 replayed true without a second audit entry', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1, state: 'canceled' });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/cancel`,
      {},
      { order_id: id },
      { 'idempotency-key': 'cancel-replay' },
    );
    assert.equal(result.status, 200);
    assert.equal((result.body as { canceled?: boolean; replayed?: boolean }).replayed, true);
    assert.equal(host.audit().filter((entry) => entry.action === 'fulfillments.order_canceled').length, 0);
  });
});

test('refund stores one row keyed by Idempotency-Key; replay stores no second row', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1 });
    const first = await route(
      host,
      'POST',
      `/orders/${id}/refunds`,
      { amount: '2500', reason: 'partial' },
      { order_id: id },
      { 'idempotency-key': 'refund-key' },
    );
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const refundCalls = callsFor(id).filter((call) => call.service === 'refund_order');
    assert.equal(refundCalls.length, 1);
    const refundInput = (refundCalls[0]?.input ?? {}) as Record<string, unknown>;
    assert.deepEqual(Object.keys(refundInput).sort(), ['actor', 'amount', 'order_id', 'refund_key']);
    assert.equal(refundInput.refund_key, 'refund-key');
    assert.equal(refundInput.amount, '2500');
    assert.ok(host.emitted().some((event) => event.name === 'order.refunded'));

    const second = await route(
      host,
      'POST',
      `/orders/${id}/refunds`,
      { amount: '2500' },
      { order_id: id },
      { 'idempotency-key': 'refund-key' },
    );
    assert.equal(second.status, 200);
    assert.equal((second.body as { replayed?: boolean }).replayed, true);
    const listed = await route(host, 'GET', `/orders/${id}/refunds`, null, { order_id: id });
    assert.equal((listed.body as { items: unknown[] }).items.length, 1);
  });
});

test('refund amount as JSON number, zero, negative, decimal or abc is bad_input; long reason is bad_input', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1 });
    const cases = [2500, '0', '-5', '1.5', 'abc'];
    for (const [index, amount] of cases.entries()) {
      const result = await route(
        host,
        'POST',
        `/orders/${id}/refunds`,
        { amount },
        { order_id: id },
        { 'idempotency-key': `bad-amt-${index}` },
      );
      assert.equal(result.status, 400, String(amount));
    }
    const long = await route(
      host,
      'POST',
      `/orders/${id}/refunds`,
      { amount: '100', reason: 'x'.repeat(501) },
      { order_id: id },
      { 'idempotency-key': 'long-reason' },
    );
    assert.equal(long.status, 400);
  });
});

test('orders refund_rejected error passes through with status 422', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      quantity: 1,
      errors: {
        refund_order: { code: 'refund_rejected', message: 'provider rejected', details: { reason: 'provider' } },
      },
    });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/refunds`,
      { amount: '100' },
      { order_id: id },
      { 'idempotency-key': 'rej' },
    );
    assert.equal(result.status, 422);
    assert.equal((result.body as { error?: { code?: string } }).error?.code, 'refund_rejected');
  });
});

test('PATCH contact forwards fields to update_order_contact; active fulfillment is order_not_editable', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 1 });
    const updated = await route(host, 'PATCH', `/orders/${id}/contact`, { email: 'a@example.com' }, { order_id: id });
    assert.equal(updated.status, 200);
    const contactCalls = callsFor(id).filter((call) => call.service === 'update_order_contact');
    assert.equal(contactCalls.length, 1);
    const contactInput = (contactCalls[0]?.input ?? {}) as Record<string, unknown>;
    assert.deepEqual(Object.keys(contactInput).sort(), ['actor', 'email', 'order_id']);
    assert.ok(host.emitted().some((event) => event.name === 'order.contact_updated'));
    const audits = host.audit().filter((entry) => entry.action === 'fulfillments.contact_updated');
    assert.equal(audits.length, 1);
    const contactEnvelope = (audits[0]?.details ?? {}) as { details?: Record<string, unknown> };
    const contactDetails = contactEnvelope.details ?? {};
    assert.deepEqual(contactDetails.fields, ['email']);
    assert.equal(JSON.stringify(contactDetails).includes('a@example.com'), false);

    await createPending(host, id, lineId, 1, 'contact-block');
    const blocked = await route(host, 'PATCH', `/orders/${id}/contact`, { email: 'b@example.com' }, { order_id: id });
    assert.equal(blocked.status, 409);
    assert.equal(
      (blocked.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'order_not_editable',
    );
    assert.equal(callsFor(id).filter((call) => call.service === 'update_order_contact').length, 1);

    const empty = await route(host, 'PATCH', `/orders/${id}/contact`, {}, { order_id: id });
    assert.equal(empty.status, 400);
  });
});

test('notes are append-only; audit holds note id with no body text; manifest has only GET and POST for notes', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1 });
    const created = await route(
      host,
      'POST',
      `/orders/${id}/notes`,
      { text: 'handle with care' },
      { order_id: id },
      { 'idempotency-key': 'note-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const audits = host.audit().filter((entry) => entry.action === 'fulfillments.note_added');
    assert.equal(audits.length, 1);
    const noteEnvelope = (audits[0]?.details ?? {}) as { details?: Record<string, unknown> };
    const noteDetails = noteEnvelope.details ?? {};
    assert.ok(noteDetails.note_id);
    assert.equal(JSON.stringify(noteDetails).includes('handle with care'), false);

    const listed = await route(host, 'GET', `/orders/${id}/notes`, null, { order_id: id });
    assert.equal((listed.body as { items: Array<{ body: string }> }).items[0]?.body, 'handle with care');

    for (const bad of ['', 'x'.repeat(2001)]) {
      const result = await route(
        host,
        'POST',
        `/orders/${id}/notes`,
        { text: bad },
        { order_id: id },
        { 'idempotency-key': `bad-note-${bad.length}` },
      );
      assert.equal(result.status, 400);
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')) as {
      routes: Array<{ method: string; path: string }>;
    };
    const noteRoutes = manifest.routes.filter((entry) => entry.path.endsWith('/notes'));
    assert.ok(noteRoutes.length >= 2);
    for (const entry of noteRoutes) {
      assert.ok(entry.method === 'GET' || entry.method === 'POST', entry.method);
    }
  });
});

test('a stub order that does not exist is not_found on every action route', async () => {
  await withHost(async (host) => {
    const cases = [
      ['POST', '/orders/missing/cancel', { 'idempotency-key': 'x' }],
      ['POST', '/orders/missing/refunds', { 'idempotency-key': 'y' }],
      ['GET', '/orders/missing/refunds', {}],
      ['PATCH', '/orders/missing/contact', {}],
      ['POST', '/orders/missing/notes', { 'idempotency-key': 'z' }],
      ['GET', '/orders/missing/notes', {}],
    ] as const;
    for (const [method, pathName, headers] of cases) {
      const body =
        pathName.endsWith('/refunds') && method === 'POST'
          ? { amount: '1' }
          : pathName.endsWith('/notes') && method === 'POST'
            ? { text: 'n' }
            : pathName.endsWith('/contact')
              ? { email: 'a@b.co' }
              : method === 'POST' || method === 'PATCH'
                ? {}
                : null;
      const result = await route(host, method, pathName, body, { order_id: 'missing' }, headers);
      assert.equal(result.status, 404, `${method} ${pathName}`);
    }
  });
});
