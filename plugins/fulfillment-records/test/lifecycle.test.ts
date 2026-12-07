import assert from 'node:assert/strict';
import test from 'node:test';
import { callsFor, createPending, route, seedOrder, withHost } from './helpers.ts';

test('ship moves pending to shipped with tracking fields and emits order.shipped', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 2 });
    const fulfillment = await createPending(host, id, lineId, 2, 'ship-1');
    const shipped = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      { carrier: 'ups', tracking_number: '1Z', tracking_url: 'https://track.example/1Z' },
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
    const body = shipped.body as {
      fulfillment: { status: string; carrier: string; tracking_number: string; shipped_at: string };
      replayed?: boolean;
    };
    assert.equal(body.fulfillment.status, 'shipped');
    assert.equal(body.fulfillment.carrier, 'ups');
    assert.equal(body.fulfillment.tracking_number, '1Z');
    assert.ok(body.fulfillment.shipped_at);
    assert.notEqual(body.replayed, true);
    const events = host.emitted().filter((event) => event.name === 'order.shipped');
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]?.payload, {
      order_id: id,
      fulfillment_id: fulfillment.id,
      tracking_number: '1Z',
      carrier: 'ups',
      tracking_url: 'https://track.example/1Z',
    });
  });
});

test('shipping a shipped fulfillment answers 200 with replayed true; canceled or delivered is invalid_state', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 3 });
    const fulfillment = await createPending(host, id, lineId, 1, 'ship-replay');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    const replay = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(replay.status, 200);
    assert.equal((replay.body as { replayed?: boolean }).replayed, true);

    const other = await createPending(host, id, lineId, 1, 'ship-cancel');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${other.id}/cancel`,
      {},
      { order_id: id, fulfillment_id: other.id },
    );
    const cancelShip = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${other.id}/ship`,
      {},
      { order_id: id, fulfillment_id: other.id },
    );
    assert.equal(cancelShip.status, 409);
    assert.equal(
      (cancelShip.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'invalid_state',
    );

    const deliveredF = await createPending(host, id, lineId, 1, 'ship-del');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${deliveredF.id}/ship`,
      {},
      { order_id: id, fulfillment_id: deliveredF.id },
    );
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${deliveredF.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: deliveredF.id },
    );
    const deliverShip = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${deliveredF.id}/ship`,
      {},
      { order_id: id, fulfillment_id: deliveredF.id },
    );
    assert.equal(deliverShip.status, 409);
    assert.equal(
      (deliverShip.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'invalid_state',
    );
  });
});

test('partial ship calls set_fulfillment_state partially_fulfilled then shipped; deliver all calls delivered', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 4 });
    const first = await createPending(host, id, lineId, 2, 'sync-1');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${first.id}/ship`,
      {},
      { order_id: id, fulfillment_id: first.id },
    );
    const callsAfterPartial = callsFor(id).filter((call) => call.service === 'set_fulfillment_state');
    const partialInput = (callsAfterPartial.at(-1)?.input ?? {}) as Record<string, unknown>;
    assert.equal(partialInput.to, 'partially_fulfilled');

    const second = await createPending(host, id, lineId, 2, 'sync-2');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${second.id}/ship`,
      {},
      { order_id: id, fulfillment_id: second.id },
    );
    const callsAfterFull = callsFor(id).filter((call) => call.service === 'set_fulfillment_state');
    const fullInput = (callsAfterFull.at(-1)?.input ?? {}) as Record<string, unknown>;
    assert.equal(fullInput.to, 'shipped');

    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${first.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: first.id },
    );
    const beforeAll = callsFor(id).filter((call) => call.service === 'set_fulfillment_state').length;
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${second.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: second.id },
    );
    const afterAll = callsFor(id).filter((call) => call.service === 'set_fulfillment_state');
    assert.ok(afterAll.length > beforeAll);
    const deliveredInput = (afterAll.at(-1)?.input ?? {}) as Record<string, unknown>;
    assert.equal(deliveredInput.to, 'delivered');
  });
});

test('order.shipped emits only catalogued fields; ship without tracking omits optional keys', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 1 });
    const fulfillment = await createPending(host, id, lineId, 1, 'ship-min');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    const payload = host.emitted().find((event) => event.name === 'order.shipped')?.payload as Record<string, unknown>;
    assert.deepEqual(Object.keys(payload).sort(), ['fulfillment_id', 'order_id']);
  });
});

test('deliver moves shipped to delivered; pending is invalid_state; repeat deliver is replayed', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 1 });
    const fulfillment = await createPending(host, id, lineId, 1, 'del-1');
    const pendingDeliver = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(pendingDeliver.status, 409);
    assert.equal(
      (pendingDeliver.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'invalid_state',
    );

    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    const delivered = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(delivered.status, 200);
    assert.equal((delivered.body as { fulfillment: { status: string } }).fulfillment.status, 'delivered');
    assert.ok(host.emitted().some((event) => event.name === 'order.delivered'));

    const replay = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/deliver`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(replay.status, 200);
    assert.equal((replay.body as { replayed?: boolean }).replayed, true);
  });
});

test('cancel fulfillment from pending returns quantity once; shipped is invalid_state; double-cancel is already_canceled', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 5 });
    const fulfillment = await createPending(host, id, lineId, 3, 'cancel-ful');
    const canceled = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/cancel`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(canceled.status, 200);
    assert.equal((canceled.body as { fulfillment: { status: string } }).fulfillment.status, 'canceled');
    assert.ok(host.emitted().some((event) => event.name === 'order.fulfillment_canceled'));

    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    assert.equal((listed.body as { lines: Array<{ fulfilled_qty: number }> }).lines[0]?.fulfilled_qty, 0);

    const again = await createPending(host, id, lineId, 3, 'cancel-reuse');
    assert.equal(again.status, 'pending');

    const double = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/cancel`,
      {},
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    assert.equal(double.status, 409);
    assert.equal(
      (double.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'already_canceled',
    );

    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${again.id}/ship`,
      {},
      { order_id: id, fulfillment_id: again.id },
    );
    const shipCancel = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${again.id}/cancel`,
      {},
      { order_id: id, fulfillment_id: again.id },
    );
    assert.equal(shipCancel.status, 409);
    assert.equal(
      (shipCancel.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'invalid_state',
    );
  });
});

test('fulfillment of another order id in the path is not_found for ship, deliver and cancel', async () => {
  await withHost(async (host) => {
    const a = await seedOrder(host, { quantity: 1, id: 'ord_a' });
    const b = await seedOrder(host, { quantity: 1, id: 'ord_b' });
    const fulfillment = await createPending(host, a.id, a.lineId, 1, 'cross');
    for (const method of ['ship', 'deliver', 'cancel'] as const) {
      const result = await route(
        host,
        'POST',
        `/orders/${b.id}/fulfillments/${fulfillment.id}/${method}`,
        {},
        { order_id: b.id, fulfillment_id: fulfillment.id },
      );
      assert.equal(result.status, 404, method);
    }
  });
});
