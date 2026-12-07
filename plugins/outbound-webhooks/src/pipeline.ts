import type { Plain, Sdk } from '#sdk';

export type Row = Awaited<ReturnType<Sdk['data']['get']>>;

export const WEBHOOK_API_VERSION = '1';

export const ALLOW_LISTS: Record<string, readonly string[]> = {
  'order.placed': ['order_id'],
  'payment.refunded': ['session_id', 'refund_key', 'amount'],
  'payment.dispute_opened': ['session_id'],
};

export const SUBSCRIBED_EVENTS = ['order.placed', 'payment.refunded', 'payment.dispute_opened'] as const;

export function handlerName(event: string): string {
  return `onEvent_${event.replace(/\./g, '_')}`;
}

const LEASE_MS = 60_000;
export const RETRY_DELAYS_MINUTES = [1, 5, 15, 60, 180, 360, 720] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1;
const BLOCKING_CODES = new Set(['network_address_denied', 'network_domain_denied', 'bad_url']);

export function canonicalJson(value: Plain): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, Plain>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function pick(payload: Record<string, Plain>, fields: readonly string[]): Record<string, Plain> {
  const out: Record<string, Plain> = {};
  for (const field of fields) {
    if (payload[field] !== undefined) out[field] = payload[field];
  }
  return out;
}

export async function eventKeyOf(sdk: Sdk, type: string, payload: Record<string, Plain>): Promise<string> {
  return sdk.crypto.sha256({ data_text: `${type}\n${canonicalJson(payload)}` });
}

export async function nextSequence(sdk: Sdk, endpointId: string): Promise<number> {
  const { row } = await sdk.data.insert_if_absent({
    table: 'webhook_sequences',
    key: ['endpoint_id'],
    row: { endpoint_id: endpointId, last_value: 0 },
  });
  const next = await sdk.data.adjust({
    table: 'webhook_sequences',
    id: row.id,
    add: { last_value: 1 },
  });
  return next.last_value as number;
}

export async function fanOut(
  sdk: Sdk,
  type: string,
  payload: Record<string, Plain>,
  now = new Date(),
): Promise<{ created: number }> {
  const fields = ALLOW_LISTS[type];
  if (!fields) return { created: 0 };
  const data = pick(payload, fields);
  const eventKey = await eventKeyOf(sdk, type, data);
  const nowIso = now.toISOString();
  let created = 0;
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({
      table: 'webhook_endpoints',
      where: { active: true },
      limit: 200,
      cursor,
    });
    for (const endpoint of page.items) {
      const wanted = endpoint.event_types as string[];
      if (!wanted.includes('*') && !wanted.includes(type)) continue;
      const seen = await sdk.data.list({
        table: 'webhook_deliveries',
        where: { endpoint_id: endpoint.id, event_key: eventKey, replay_n: 0 },
        limit: 1,
      });
      if (seen.items.length > 0) continue; // re-run of the same outbox event: no row, no sequence number
      const sequenceNumber = await nextSequence(sdk, endpoint.id);
      const res = await sdk.data.insert_if_absent({
        table: 'webhook_deliveries',
        key: ['endpoint_id', 'event_key', 'replay_n'],
        row: {
          endpoint_id: endpoint.id,
          event_key: eventKey,
          replay_n: 0,
          event_type: type,
          event_time: nowIso,
          payload: data,
          sequence_number: sequenceNumber,
          status: 'pending',
          attempt: 0,
          next_attempt_at: nowIso,
          last_status_code: null,
          last_error: null,
          finished_at: null,
        },
      });
      if (res.inserted) created += 1;
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { created };
}

export async function buildEnvelope(sdk: Sdk, endpoint: Row, delivery: Row): Promise<Record<string, Plain>> {
  return {
    id: `evt_${String(delivery.event_key).slice(0, 32)}`,
    type: String(delivery.event_type),
    time: String(delivery.event_time),
    data: delivery.payload as Plain,
    tenant_id: ((await sdk.settings.get('envelope_tenant_id')) as string | null) ?? null,
    store_id: ((await sdk.settings.get('envelope_store_id')) as string | null) ?? null,
    api_version: String(endpoint.api_version),
    sequence_number: Number(delivery.sequence_number),
  };
}

export async function signatureHeader(sdk: Sdk, timestamp: string, body: string, now = new Date()): Promise<string> {
  const signed = `${timestamp}.${body}`;
  const current = await sdk.crypto.hmac({ secret: 'signing_secret', data_text: signed });
  let header = `v1=${current}`;
  const until = Date.parse(String((await sdk.settings.get('previous_valid_until')) ?? ''));
  if (Number.isFinite(until) && until > now.getTime()) {
    try {
      header += `,v1=${await sdk.crypto.hmac({ secret: 'signing_secret_previous', data_text: signed })}`;
    } catch (err) {
      if ((err as { code?: string }).code !== 'secret_not_set') throw err;
    }
  }
  return header;
}

export async function deliverDue(sdk: Sdk, now = new Date()): Promise<{ attempted: number; skipped: number }> {
  const due = await sdk.data.list({
    table: 'webhook_deliveries',
    where: { status: { in: ['pending', 'retry', 'sending'] }, next_attempt_at: { lte: now.toISOString() } },
    order_by: { column: 'next_attempt_at', direction: 'asc' },
    limit: 50,
  });
  let attempted = 0;
  let skipped = 0;
  for (const delivery of due.items) {
    // One row after another keeps the per-tick cost bounded.
    if (await attemptDelivery(sdk, delivery, now)) attempted += 1;
    else skipped += 1;
  }
  return { attempted, skipped };
}

export async function attemptDelivery(sdk: Sdk, delivery: Row, now: Date): Promise<boolean> {
  const nowIso = now.toISOString();
  let endpoint: Row;
  try {
    endpoint = await sdk.data.get({ table: 'webhook_endpoints', id: delivery.endpoint_id as string });
  } catch (err) {
    if ((err as { code?: string }).code !== 'not_found') throw err;
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: { status: 'canceled', finished_at: nowIso, next_attempt_at: null },
    });
    return false;
  }
  if (endpoint.active !== true) {
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: { status: 'held', next_attempt_at: null },
    });
    return false;
  }
  // Only one tick or instance wins the lease; a crashed claim becomes due again once the lease expires.
  try {
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      require: [
        { field: 'status', op: 'eq', value: String(delivery.status) },
        { field: 'next_attempt_at', op: 'lte', value: nowIso },
      ],
      set: { status: 'sending', next_attempt_at: new Date(now.getTime() + LEASE_MS).toISOString() },
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'precondition_failed') return false;
    throw err;
  }
  const attempt = (delivery.attempt as number) + 1;
  const envelope = await buildEnvelope(sdk, endpoint, delivery);
  const body = JSON.stringify(envelope);
  const timestamp = String(Math.floor(now.getTime() / 1000));
  let signature: string;
  try {
    signature = await signatureHeader(sdk, timestamp, body, now);
  } catch (err) {
    if ((err as { code?: string }).code !== 'secret_not_set') throw err;
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: {
        status: (delivery.attempt as number) > 0 ? 'retry' : 'pending',
        next_attempt_at: new Date(now.getTime() + 5 * 60_000).toISOString(),
        last_error: 'signing_secret_not_set',
      },
    });
    return false;
  }
  const configured = Number(await sdk.settings.get('delivery_timeout_ms'));
  const timeout_ms = Math.min(
    30_000,
    Math.max(1_000, Number.isFinite(configured) && configured > 0 ? configured : 5_000),
  );

  let res: Awaited<ReturnType<Sdk['network']['fetch']>>;
  try {
    res = await sdk.network.fetch(endpoint.url as string, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Webhook-Id': envelope.id as string,
        'Webhook-Delivery': delivery.id,
        'Webhook-Timestamp': timestamp,
        'Webhook-Signature': signature,
      },
      body,
      timeout_ms,
      response: 'text',
    });
  } catch (err) {
    return recordFailure(sdk, endpoint, delivery, attempt, now, effectiveErrorCode(err), null);
  }
  if (res.status >= 200 && res.status < 300) {
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: {
        status: 'delivered',
        attempt,
        last_status_code: res.status,
        last_error: null,
        finished_at: nowIso,
        next_attempt_at: null,
      },
    });
    return true;
  }
  return recordFailure(sdk, endpoint, delivery, attempt, now, `http_${res.status}`, res.status);
}

function effectiveErrorCode(err: unknown): string {
  const record = (err as { code?: unknown; details?: { reason?: unknown } | null } | null) ?? null;
  const code = typeof record?.code === 'string' && /^[a-z0-9_]+$/.test(record.code) ? record.code : 'network_failed';
  if (code === 'bad_input' && record?.details?.reason === 'bad_url') return 'bad_url';
  return code;
}

function disableReasonFor(code: string): string {
  if (code === 'network_address_denied') return 'address_denied';
  if (code === 'network_domain_denied') return 'domain_denied';
  return code;
}

async function recordFailure(
  sdk: Sdk,
  endpoint: Row,
  delivery: Row,
  attempt: number,
  now: Date,
  code: string,
  status: number | null,
): Promise<boolean> {
  const nowIso = now.toISOString();
  if (BLOCKING_CODES.has(code)) {
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: {
        status: 'blocked',
        attempt,
        last_error: code,
        last_status_code: null,
        finished_at: nowIso,
        next_attempt_at: null,
      },
    });
    await disableEndpoint(sdk, endpoint, disableReasonFor(code));
    return true;
  }
  if (attempt >= MAX_ATTEMPTS) {
    await sdk.data.adjust({
      table: 'webhook_deliveries',
      id: delivery.id,
      set: {
        status: 'dead_letter',
        attempt,
        last_error: code,
        last_status_code: status,
        finished_at: nowIso,
        next_attempt_at: null,
      },
    });
    await disableEndpoint(sdk, endpoint, 'delivery_dead_lettered');
    return true;
  }
  const delayMs = RETRY_DELAYS_MINUTES[attempt - 1] * 60_000;
  await sdk.data.adjust({
    table: 'webhook_deliveries',
    id: delivery.id,
    set: {
      status: 'retry',
      attempt,
      last_error: code,
      last_status_code: status,
      next_attempt_at: new Date(now.getTime() + delayMs).toISOString(),
    },
  });
  return true;
}

export async function disableEndpoint(sdk: Sdk, endpoint: Row, reason: string): Promise<void> {
  for (let tries = 0; tries < 2; tries += 1) {
    const fresh = await sdk.data.get({ table: 'webhook_endpoints', id: endpoint.id });
    if (fresh.active !== true) return;
    try {
      await sdk.data.update({
        table: 'webhook_endpoints',
        id: fresh.id,
        expected_version: fresh.version,
        patch: { active: false, disabled_at: new Date().toISOString(), disabled_reason: reason },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'version_conflict') continue;
      throw err;
    }
    await sdk.events.emit('webhook.endpoint_disabled', { endpoint_id: fresh.id, reason });
    await sdk.audit.record({ action: 'webhook.endpoint_disabled', target: fresh.id, details: { reason } });
    return;
  }
}

export async function purgeDeliveries(sdk: Sdk, now = new Date()): Promise<Record<string, number>> {
  const configured = Number(await sdk.settings.get('retention_days'));
  const days = Math.min(3650, Math.max(1, Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 30));
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const counts: Record<string, number> = {};
  for (const status of ['delivered', 'dead_letter', 'blocked', 'canceled']) {
    const page = await sdk.data.list({
      table: 'webhook_deliveries',
      where: { status, finished_at: { lte: cutoff } },
      limit: 50,
    });
    if (page.items.length > 0) {
      await sdk.data.batch({
        operations: page.items.map((row) => ({ op: 'delete' as const, table: 'webhook_deliveries', id: row.id })),
      });
    }
    counts[status] = page.items.length;
  }
  return counts;
}
