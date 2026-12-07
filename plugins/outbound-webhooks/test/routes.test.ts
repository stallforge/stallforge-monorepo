import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import type { Plain } from '#sdk';
import { handlers } from '../src/index.ts';
import { memorySdk } from './support/memory-sdk.ts';

function callReq(overrides: Record<string, Plain> = {}): Record<string, Plain> {
  return {
    method: 'POST',
    path: '/endpoints',
    params: {},
    query: {},
    headers: { 'idempotency-key': 'k1' },
    body: null,
    ...overrides,
  };
}

describe('endpoint management routes', () => {
  test('createEndpoint validates input, enforces 50-cap and uniqueness, and audits host only', async () => {
    const m = memorySdk();
    const res = (await handlers.createEndpoint(
      callReq({
        body: {
          url: 'https://hooks.example.com/webhooks/secret-path',
          event_types: ['order.placed'],
          description: 'Primary store feed',
        },
      }),
      m.ctx,
    )) as { status: number; body: { endpoint: Record<string, unknown> } };

    assert.equal(res.status, 201);
    const ep = res.body.endpoint;
    assert.equal(ep.url, 'https://hooks.example.com/webhooks/secret-path');
    assert.equal(ep.active, true);
    assert.equal(ep.api_version, '1');
    assert.equal(ep.disabled_at, null);
    assert.equal(ep.disabled_reason, null);
    assert.equal(ep.version, 1);

    assert.deepEqual(m.audit, [
      {
        action: 'webhook.endpoint_created',
        target: ep.id,
        details: { host: 'hooks.example.com' },
      },
    ]);

    await assert.rejects(
      handlers.createEndpoint(
        callReq({
          body: { url: 'https://hooks.example.com/webhooks/secret-path', event_types: ['order.placed'] },
        }),
        m.ctx,
      ),
      { code: 'conflict' },
    );

    await assert.rejects(
      handlers.createEndpoint(
        callReq({
          body: { url: 'https://other.example.com/in', event_types: ['unknown.event'] },
        }),
        m.ctx,
      ),
      { code: 'bad_input' },
    );

    await assert.rejects(
      handlers.createEndpoint(
        callReq({
          body: { url: 'http://insecure.example.com/in', event_types: ['order.placed'] },
        }),
        m.ctx,
      ),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'bad_input' && err.details?.reason === 'https_only',
    );

    for (let i = 1; i < 50; i += 1) {
      await handlers.createEndpoint(
        callReq({
          body: { url: `https://bulk-${i}.example.com/in`, event_types: ['order.placed'] },
        }),
        m.ctx,
      );
    }

    await assert.rejects(
      handlers.createEndpoint(
        callReq({
          body: { url: 'https://over-limit.example.com/in', event_types: ['order.placed'] },
        }),
        m.ctx,
      ),
      { code: 'conflict' },
    );
  });

  test('listEndpoints paginates by cursor, update checks version, and delete removes row', async () => {
    const m = memorySdk();
    const createdIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const r = (await handlers.createEndpoint(
        callReq({
          body: { url: `https://ep-${i}.example.com/in`, event_types: ['order.placed'] },
        }),
        m.ctx,
      )) as { body: { endpoint: { id: string } } };
      createdIds.push(r.body.endpoint.id);
    }

    const p1 = (await handlers.listEndpoints(callReq({ method: 'GET', query: { limit: '2' } }), m.ctx)) as {
      status: number;
      body: { items: { id: string }[]; next_cursor: string | null };
    };
    assert.equal(p1.status, 200);
    assert.equal(p1.body.items.length, 2);
    assert.ok(typeof p1.body.next_cursor === 'string');

    const p2 = (await handlers.listEndpoints(
      callReq({ method: 'GET', query: { limit: '2', cursor: p1.body.next_cursor } }),
      m.ctx,
    )) as {
      status: number;
      body: { items: { id: string }[]; next_cursor: string | null };
    };
    assert.equal(p2.body.items.length, 1);
    assert.equal(p2.body.next_cursor, null);
    assert.deepEqual([...p1.body.items.map((x) => x.id), ...p2.body.items.map((x) => x.id)], createdIds);

    const updated = (await handlers.updateEndpoint(
      callReq({
        method: 'PUT',
        params: { id: createdIds[0] },
        body: {
          url: 'https://updated.example.com/hook',
          event_types: ['order.placed', 'payment.refunded'],
          expected_version: 1,
        },
      }),
      m.ctx,
    )) as { status: number; body: { endpoint: Record<string, unknown> } };
    assert.equal(updated.status, 200);
    assert.equal(updated.body.endpoint.url, 'https://updated.example.com/hook');
    assert.equal(updated.body.endpoint.version, 2);

    await assert.rejects(
      handlers.updateEndpoint(
        callReq({
          method: 'PUT',
          params: { id: createdIds[0] },
          body: { description: 'stale', expected_version: 1 },
        }),
        m.ctx,
      ),
      { code: 'version_conflict' },
    );

    const deleted = (await handlers.deleteEndpoint(
      callReq({ method: 'DELETE', params: { id: createdIds[0] } }),
      m.ctx,
    )) as { status: number; body: { deleted: boolean } };
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted, true);

    await assert.rejects(m.sdk.data.get({ table: 'webhook_endpoints', id: createdIds[0] }), { code: 'not_found' });
  });

  test('enableEndpoint reactivates disabled endpoint and moves held rows back to pending in batches of 50', async () => {
    const m = memorySdk();
    const ep = await m.sdk.data.insert({
      table: 'webhook_endpoints',
      row: {
        url: 'https://disabled.example.com/hook',
        description: null,
        event_types: ['order.placed'],
        active: false,
        api_version: '1',
        disabled_at: '2026-12-07T10:00:00.000Z',
        disabled_reason: 'delivery_dead_lettered',
      },
    });
    const other = await m.sdk.data.insert({
      table: 'webhook_endpoints',
      row: {
        url: 'https://other-disabled.example.com/hook',
        description: null,
        event_types: ['order.placed'],
        active: false,
        api_version: '1',
        disabled_at: '2026-12-07T10:00:00.000Z',
        disabled_reason: 'delivery_dead_lettered',
      },
    });

    for (let i = 1; i <= 55; i += 1) {
      await m.sdk.data.insert({
        table: 'webhook_deliveries',
        row: {
          endpoint_id: ep.id,
          event_key: `key_${i}`,
          replay_n: 0,
          event_type: 'order.placed',
          event_time: '2026-12-07T10:00:00.000Z',
          payload: { order_id: `o_${i}` },
          sequence_number: i,
          status: 'held',
          attempt: 0,
          next_attempt_at: null,
          last_status_code: null,
          last_error: null,
          finished_at: null,
        },
      });
    }
    await m.sdk.data.insert({
      table: 'webhook_deliveries',
      row: {
        endpoint_id: ep.id,
        event_key: 'already_done',
        replay_n: 0,
        event_type: 'order.placed',
        event_time: '2026-12-07T10:00:00.000Z',
        payload: { order_id: 'o_done' },
        sequence_number: 99,
        status: 'delivered',
        attempt: 1,
        next_attempt_at: null,
        last_status_code: 200,
        last_error: null,
        finished_at: '2026-12-07T10:01:00.000Z',
      },
    });
    await m.sdk.data.insert({
      table: 'webhook_deliveries',
      row: {
        endpoint_id: other.id,
        event_key: 'other_held',
        replay_n: 0,
        event_type: 'order.placed',
        event_time: '2026-12-07T10:00:00.000Z',
        payload: { order_id: 'o_other' },
        sequence_number: 1,
        status: 'held',
        attempt: 0,
        next_attempt_at: null,
        last_status_code: null,
        last_error: null,
        finished_at: null,
      },
    });

    const firstEnable = (await handlers.enableEndpoint(callReq({ params: { id: ep.id } }), m.ctx)) as {
      status: number;
      body: { endpoint: Record<string, unknown>; released: number };
    };
    assert.equal(firstEnable.status, 200);
    assert.equal(firstEnable.body.endpoint.active, true);
    assert.equal(firstEnable.body.endpoint.disabled_at, null);
    assert.equal(firstEnable.body.endpoint.disabled_reason, null);
    assert.equal(firstEnable.body.released, 55);

    const all = await m.rows('webhook_deliveries');
    const forEp = all.filter((r) => r.endpoint_id === ep.id && r.event_key !== 'already_done');
    assert.equal(forEp.length, 55);
    assert.ok(forEp.every((r) => r.status === 'pending' && typeof r.next_attempt_at === 'string'));
    assert.equal(all.find((r) => r.event_key === 'already_done')?.status, 'delivered');
    assert.equal(all.find((r) => r.endpoint_id === other.id)?.status, 'held');

    const secondEnable = (await handlers.enableEndpoint(callReq({ params: { id: ep.id } }), m.ctx)) as {
      status: number;
      body: { released: number };
    };
    assert.equal(secondEnable.status, 200);
    assert.equal(secondEnable.body.released, 0);
  });

  test('manifest routes carry policies and required idempotency on mutating methods', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')) as {
      routes: { method: string; policy?: string; idempotency?: string }[];
    };
    assert.ok(manifest.routes.length >= 5);
    for (const route of manifest.routes) {
      assert.ok(route.policy === 'webhooks:read' || route.policy === 'webhooks:write');
      if (route.method !== 'GET') {
        assert.equal(route.idempotency, 'required');
      }
    }
  });
});
