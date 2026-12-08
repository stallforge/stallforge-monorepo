import assert from 'node:assert/strict';
import test from 'node:test';
import { route, seedOrder, withHost } from './helpers.ts';

test('privacy.erasure_requested redacts notes, refund reasons and provider blobs for one customer only', async () => {
  await withHost(async (host) => {
    const keep = await seedOrder(host, { quantity: 1, customer_id: 'cus_keep', id: 'ord_keep' });
    const target = await seedOrder(host, { quantity: 1, customer_id: 'cus_erase', id: 'ord_erase' });

    await route(
      host,
      'POST',
      `/orders/${keep.id}/notes`,
      { text: 'keep me' },
      { order_id: keep.id },
      { 'idempotency-key': 'k-note' },
    );
    await route(
      host,
      'POST',
      `/orders/${target.id}/notes`,
      { text: 'erase me' },
      { order_id: target.id },
      { 'idempotency-key': 'e-note' },
    );
    await route(
      host,
      'POST',
      `/orders/${target.id}/refunds`,
      { amount: '100', reason: 'secret reason' },
      { order_id: target.id },
      { 'idempotency-key': 'e-ref' },
    );
    const withBlob = await route(
      host,
      'POST',
      `/orders/${target.id}/fulfillments`,
      {
        items: [{ order_line_id: target.lineId, quantity: 1 }],
        tracking_url: 'https://track.example/x',
        provider_data: { label: 'secret' },
        carrier: 'ups',
        tracking_number: '1Z999',
      },
      { order_id: target.id },
      { 'idempotency-key': 'blob' },
    );
    assert.equal(withBlob.status, 201, JSON.stringify(withBlob.body));

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_erase',
      customer_id: 'cus_erase',
    });

    const targetNotes = await route(host, 'GET', `/orders/${target.id}/notes`, null, { order_id: target.id });
    const targetNote = (targetNotes.body as { items: Array<{ body: string; redacted: boolean }> }).items[0];
    assert.equal(targetNote?.body, '[redacted]');
    assert.equal(targetNote?.redacted, true);

    const keepNotes = await route(host, 'GET', `/orders/${keep.id}/notes`, null, { order_id: keep.id });
    assert.equal((keepNotes.body as { items: Array<{ body: string }> }).items[0]?.body, 'keep me');

    const refunds = await route(host, 'GET', `/orders/${target.id}/refunds`, null, { order_id: target.id });
    assert.equal((refunds.body as { items: Array<{ reason: string | null }> }).items[0]?.reason, null);

    const listed = await route(host, 'GET', `/orders/${target.id}/fulfillments`, null, { order_id: target.id });
    const row = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(row?.provider_data, null);
    assert.equal(row?.tracking_url, null);
    assert.equal(row?.carrier, 'ups');
    assert.equal(row?.tracking_number, '1Z999');
  });
});

test('orders list_by_customer failure propagates and emits no completion', async () => {
  await withHost(async (host) => {
    await seedOrder(host, {
      quantity: 1,
      customer_id: 'cus_fail',
      id: 'ord_fail',
      errors: {
        list_by_customer: { code: 'conflict', message: 'orders down', details: { reason: 'unavailable' } },
      },
    });
    // Host event dispatch swallows subscriber errors; call the handler directly to assert propagation.
    await assert.rejects(
      () =>
        host.callHandler('fulfillment-records', 'onErasureRequested', {
          request_id: 'req_fail',
          customer_id: 'cus_fail',
        }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(
      host
        .emitted()
        .filter(
          (event) =>
            event.name === 'privacy.erasure_completed' &&
            (event.payload as { request_id?: string }).request_id === 'req_fail',
        ).length,
      0,
    );
  });
});

test('erasure is idempotent and emits privacy.erasure_completed each time; empty customer still completes', async () => {
  await withHost(async (host) => {
    await seedOrder(host, { quantity: 1, customer_id: 'cus_idem', id: 'ord_idem' });
    await route(
      host,
      'POST',
      '/orders/ord_idem/notes',
      { text: 'once' },
      { order_id: 'ord_idem' },
      { 'idempotency-key': 'idem-note' },
    );

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_idem',
      customer_id: 'cus_idem',
    });
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_idem',
      customer_id: 'cus_idem',
    });
    const completed = host
      .emitted()
      .filter(
        (event) =>
          event.name === 'privacy.erasure_completed' &&
          (event.payload as { request_id?: string }).request_id === 'req_idem',
      );
    assert.equal(completed.length, 2);
    for (const event of completed) {
      assert.deepEqual(event.payload, { request_id: 'req_idem', plugin: 'fulfillment-records' });
    }

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_empty',
      customer_id: 'cus_nobody',
    });
    assert.ok(
      host
        .emitted()
        .some(
          (event) =>
            event.name === 'privacy.erasure_completed' &&
            (event.payload as { request_id?: string }).request_id === 'req_empty',
        ),
    );
  });
});

test('privacy.erasure_requested redacts guest orders matched by email_hash', async () => {
  await withHost(async (host) => {
    const hash = 'a'.repeat(64);
    const owned = await seedOrder(host, {
      quantity: 1,
      customer_id: 'cus_hash',
      id: 'ord_owned_hash',
      email_hash: hash,
    });
    const guest = await seedOrder(host, {
      quantity: 1,
      customer_id: null,
      id: 'ord_guest_hash',
      email_hash: hash,
    });
    for (const order of [owned, guest]) {
      await route(
        host,
        'POST',
        `/orders/${order.id}/notes`,
        { text: `note-${order.id}` },
        { order_id: order.id },
        { 'idempotency-key': `note-${order.id}` },
      );
      await route(
        host,
        'POST',
        `/orders/${order.id}/refunds`,
        { amount: '50', reason: `reason-${order.id}` },
        { order_id: order.id },
        { 'idempotency-key': `ref-${order.id}` },
      );
    }

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_guest_hash',
      customer_id: 'cus_hash',
      email_hash: hash,
    });

    for (const order of [owned, guest]) {
      const notes = await route(host, 'GET', `/orders/${order.id}/notes`, null, { order_id: order.id });
      const note = (notes.body as { items: Array<{ body: string; redacted: boolean }> }).items[0];
      assert.equal(note?.body, '[redacted]');
      assert.equal(note?.redacted, true);
      const refunds = await route(host, 'GET', `/orders/${order.id}/refunds`, null, { order_id: order.id });
      assert.equal((refunds.body as { items: Array<{ reason: string | null }> }).items[0]?.reason, null);
    }
  });
});
