// End-to-end proof that the outbound-webhooks plugin reacts cleanly to the real host network guard and real crypto area.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const TEST_SECRET = 'test-only-webhook-signing-secret';

async function readJson(response, label) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} expected JSON (${response.status}): ${text}`, { cause: error });
  }
}

async function drainRelay(commerce) {
  const relay = commerce.h.kernel.services.relay;
  for (let i = 0; i < 20; i += 1) {
    const out = await relay.tick();
    const pending = await commerce.h.kernel.store.get(
      "SELECT COUNT(*) AS n FROM event_outbox WHERE status = 'pending'",
      [],
    );
    if ((out?.delivered ?? 0) === 0 && (out?.failed ?? 0) === 0 && Number(pending?.n ?? 0) === 0) break;
  }
}

async function emitOrderPlaced(commerce, orderId) {
  const scope = commerce.scope();
  await commerce.h.kernel.loader.host.events.emit('orders', 'order.placed', { order_id: orderId }, { scope });
  await drainRelay(commerce);
}

test('outbound-webhooks reacts to the real host egress guard across private DNS, literal IPv4-mapped IPv6, DNS rebinding, and public delivery', {
  skip: skipPg || (!BUNDLE && 'PG_PLUGIN_BUNDLE is not set'),
}, async (t) => {
  const resolved = [];
  const hostCalls = new Map();
  const sent = [];

  const resolve = async (host) => {
    resolved.push(host);
    const count = (hostCalls.get(host) ?? 0) + 1;
    hostCalls.set(host, count);
    if (host === 'private-dns.example.test') {
      return [{ address: '127.0.0.1', family: 4 }];
    }
    if (host === 'rebind.example.test') {
      return count === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
    }
    if (host === 'public.example.test') {
      return [{ address: '93.184.216.34', family: 4 }];
    }
    throw new Error(`unexpected lookup for ${host}`);
  };

  const pinned = async (request) => {
    sent.push({
      hostname: request.url.hostname,
      pathname: request.url.pathname,
      address: request.address,
      family: request.family,
      method: request.method,
      headers: { ...request.headers },
      body: request.body,
    });
    return {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bytes: Buffer.from('{"received":true}'),
    };
  };

  const commerce = await bootCommerce(t, {
    network: { allowLoopback: false, resolve, pinned },
  });
  const scope = commerce.scope();
  const hostScope = { tenantId: scope.tenant, storeId: scope.store };
  commerce.run.log('info', 'outbound_webhooks_e2e_booted', {
    tenant: scope.tenant,
    store: scope.store,
    runId: commerce.run.runId,
  });

  await commerce.h.kernel.loader.host.setSecret('outbound-webhooks', 'signing_secret', TEST_SECRET);
  await commerce.setSetting('outbound-webhooks', 'envelope_tenant_id', scope.tenant, hostScope);
  await commerce.setSetting('outbound-webhooks', 'envelope_store_id', scope.store, hostScope);
  commerce.run.log('info', 'outbound_webhooks_e2e_configured', {
    plugin: 'outbound-webhooks',
    tenant: scope.tenant,
    store: scope.store,
  });

  const createEndpoint = async (url, keyPrefix) => {
    const res = await commerce.call('POST', '/plugins/outbound-webhooks/endpoints', {
      headers: { 'Idempotency-Key': `${keyPrefix}-${randomBytes(4).toString('hex')}` },
      body: { url, event_types: ['order.placed'] },
    });
    assert.equal(res.status, 201, await res.clone().text());
    return (await readJson(res, `create ${keyPrefix}`)).endpoint;
  };

  const listEndpoints = async () =>
    (await readJson(await commerce.call('GET', '/plugins/outbound-webhooks/endpoints'), 'list endpoints')).items;

  const listDeliveries = async (endpointId) =>
    (
      await readJson(
        await commerce.call('GET', `/plugins/outbound-webhooks/deliveries?endpoint_id=${endpointId}`),
        `list deliveries ${endpointId}`,
      )
    ).items;

  // 1. Endpoint hostname resolves to 127.0.0.1: blocked and disabled by the real host guard.
  const epPrivate = await createEndpoint('https://private-dns.example.test/hook', 'ep-private');
  commerce.run.log('info', 'outbound_webhooks_e2e_endpoint', { case: 'private_dns', endpoint_id: epPrivate.id });
  await emitOrderPlaced(commerce, 'ord_e2e_1');
  await commerce.runJob('outbound-webhooks', 'deliver-webhooks');

  const privateDeliveries = await listDeliveries(epPrivate.id);
  assert.equal(privateDeliveries.length, 1);
  assert.equal(privateDeliveries[0].status, 'blocked');
  assert.equal(privateDeliveries[0].last_error, 'network_address_denied');
  assert.equal(privateDeliveries[0].attempt, 1);
  assert.equal(sent.length, 0);
  assert.ok(resolved.includes('private-dns.example.test'));

  const afterPrivate = (await listEndpoints()).find((e) => e.id === epPrivate.id);
  assert.equal(afterPrivate?.active, false);
  assert.equal(afterPrivate?.disabled_reason, 'address_denied');

  // 2. Direct DB row with [::ffff:7f00:1] bypassing registration: blocked without calling resolve or pinned.
  const resolveBeforeBypass = resolved.length;
  const sentBeforeBypass = sent.length;
  const epBypass = await commerce.h.kernel.loader.backend.execute(scope, 'outbound-webhooks', 'insert', {
    table: 'webhook_endpoints',
    row: {
      url: 'https://[::ffff:7f00:1]/in',
      description: 'bypassed literal',
      event_types: ['order.placed'],
      active: true,
      api_version: '1',
      disabled_at: null,
      disabled_reason: null,
    },
  });
  commerce.run.log('info', 'outbound_webhooks_e2e_endpoint', { case: 'bypass_literal', endpoint_id: epBypass.id });
  await emitOrderPlaced(commerce, 'ord_e2e_2');
  await commerce.runJob('outbound-webhooks', 'deliver-webhooks');

  const bypassDeliveries = await listDeliveries(epBypass.id);
  assert.equal(bypassDeliveries.length, 1);
  assert.equal(bypassDeliveries[0].status, 'blocked');
  assert.equal(bypassDeliveries[0].last_error, 'network_address_denied');
  assert.equal(resolved.length, resolveBeforeBypass);
  assert.equal(sent.length, sentBeforeBypass);

  const afterBypass = (await listEndpoints()).find((e) => e.id === epBypass.id);
  assert.equal(afterBypass?.active, false);
  assert.equal(afterBypass?.disabled_reason, 'address_denied');

  // 3. Rebinding: first resolve answers public IP (delivered via pinned); second answers 127.0.0.1 (blocked, never pinned).
  const epRebind = await createEndpoint('https://rebind.example.test/hook', 'ep-rebind');
  commerce.run.log('info', 'outbound_webhooks_e2e_endpoint', { case: 'rebinding', endpoint_id: epRebind.id });
  await emitOrderPlaced(commerce, 'ord_e2e_3a');
  await commerce.runJob('outbound-webhooks', 'deliver-webhooks');

  const rebindFirst = await listDeliveries(epRebind.id);
  assert.equal(rebindFirst.length, 1);
  assert.equal(rebindFirst[0].status, 'delivered');
  assert.equal(sent.filter((s) => s.hostname === 'rebind.example.test').length, 1);
  assert.equal(sent.at(-1)?.address, '93.184.216.34');
  assert.equal(sent.at(-1)?.family, 4);

  await emitOrderPlaced(commerce, 'ord_e2e_3b');
  await commerce.runJob('outbound-webhooks', 'deliver-webhooks');

  const rebindDeliveries = await listDeliveries(epRebind.id);
  assert.equal(rebindDeliveries.length, 2);
  const secondRebind = rebindDeliveries.find((d) => d.id !== rebindFirst[0].id);
  assert.equal(secondRebind?.status, 'blocked');
  assert.equal(secondRebind?.last_error, 'network_address_denied');
  assert.equal(sent.filter((s) => s.hostname === 'rebind.example.test').length, 1);

  const afterRebind = (await listEndpoints()).find((e) => e.id === epRebind.id);
  assert.equal(afterRebind?.active, false);
  assert.equal(afterRebind?.disabled_reason, 'address_denied');

  // 4. Public endpoint receives a signed delivery verified with the shared secret.
  const epPublic = await createEndpoint('https://public.example.test/hook', 'ep-public');
  commerce.run.log('info', 'outbound_webhooks_e2e_endpoint', { case: 'public_signed', endpoint_id: epPublic.id });
  await emitOrderPlaced(commerce, 'ord_e2e_4');
  await commerce.runJob('outbound-webhooks', 'deliver-webhooks');

  const publicDeliveries = await listDeliveries(epPublic.id);
  assert.equal(publicDeliveries.length, 1);
  assert.equal(publicDeliveries[0].status, 'delivered');
  assert.equal(publicDeliveries[0].last_status_code, 200);

  const publicSent = sent.find((s) => s.hostname === 'public.example.test');
  assert.ok(publicSent);
  assert.equal(publicSent.address, '93.184.216.34');
  assert.equal(publicSent.method, 'POST');
  const ts = String(publicSent.headers['Webhook-Timestamp']);
  const expectedSig = `v1=${createHmac('sha256', TEST_SECRET).update(`${ts}.${publicSent.body}`).digest('hex')}`;
  assert.equal(publicSent.headers['Webhook-Signature'], expectedSig);
  assert.equal(publicSent.headers['Webhook-Delivery'], publicDeliveries[0].id);

  const parsedEnvelope = JSON.parse(publicSent.body);
  assert.equal(parsedEnvelope.id, publicSent.headers['Webhook-Id']);
  assert.equal(parsedEnvelope.type, 'order.placed');
  assert.deepEqual(parsedEnvelope.data, { order_id: 'ord_e2e_4' });
  assert.equal(parsedEnvelope.tenant_id, scope.tenant);
  assert.equal(parsedEnvelope.store_id, scope.store);
});
