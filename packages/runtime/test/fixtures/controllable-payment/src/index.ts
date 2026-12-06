// A payment provider a race test controls. Test code only; not a required plugin.
// Knobs, set through POST /control and kept in the `knobs` table so they also work across processes:
//   gate              'closed' makes authorize wait until it is anything else
//   outcome           'authorized' (default), 'captured' or 'declined': what authorize settles a session to
//   void_supported    '0' makes voidPayment answer not_supported
//   block_get_status  '1' makes getStatus on an authorized session wait until `unblock` is '1'
// Markers the fixture writes for the test: authorize_waiting, authorized and blocked in `knobs`, one `calls` row per
// provider call. A fixture plugin has no file system, so the test reads these rows through the data layer.
import type { Handlers, Plain, PluginContext, PluginModule } from '#sdk';

const WEBHOOK_TOLERANCE_SECONDS = 300;
const POLL_MS = 25;
// Below the host's per-call timeout, so a gate the test never opens fails the call instead of the host timing it out.
const WAIT_MS = 3_500;
const STATUSES = new Set([
  'created',
  'requires_action',
  'pending',
  'authorized',
  'captured',
  'declined',
  'canceled',
  'refunded',
]);
const UNPAID = new Set(['created', 'requires_action', 'pending']);
const MINOR = /^(0|[1-9][0-9]{0,18})$/;

type Row = Record<string, unknown> & { id: string; version: number };

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'internal_error';
};
const text = (row: Record<string, unknown>, key: string): string => {
  const value = row[key];
  return typeof value === 'string' ? value : '';
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function knob(ctx: PluginContext, name: string): Promise<string | null> {
  const page = await ctx.sdk.data.list({ table: 'knobs', where: { name }, limit: 1 });
  const row = page.items[0];
  return row === undefined ? null : text(row, 'value');
}

async function setKnob(ctx: PluginContext, name: string, value: string): Promise<void> {
  for (let tries = 0; tries < 5; tries += 1) {
    const made = await ctx.sdk.data.insert_if_absent({ table: 'knobs', key: ['name'], row: { name, value } });
    if (made.inserted || made.row.value === value) return;
    try {
      await ctx.sdk.data.update({
        table: 'knobs',
        id: made.row.id,
        patch: { value },
        expected_version: made.row.version,
      });
      return;
    } catch (error) {
      if (codeOf(error) !== 'version_conflict' && codeOf(error) !== 'conflict') throw error;
    }
  }
  throw fail('conflict', `knob ${name} kept changing`);
}

/** Waits while `blocked()` holds; fails with `unavailable` after WAIT_MS. */
async function waitWhile(blocked: () => Promise<boolean>, what: string): Promise<void> {
  const until = Date.now() + WAIT_MS;
  while (await blocked()) {
    if (Date.now() > until) throw fail('unavailable', `${what} did not open in time`);
    await sleep(POLL_MS);
  }
}

async function note(ctx: PluginContext, handler: string, sessionId: string): Promise<void> {
  await ctx.sdk.data.insert({ table: 'calls', row: { handler, session_id: sessionId } });
}

async function load(ctx: PluginContext, sessionId: string): Promise<Row> {
  const page = await ctx.sdk.data.list({ table: 'sessions', where: { session_id: sessionId }, limit: 1 });
  const row = page.items[0];
  if (row === undefined) throw fail('not_found', `session ${sessionId} was not found`);
  return row as Row;
}

/** Stores a new status and announces it; an unchanged status writes and announces nothing. */
async function settle(ctx: PluginContext, sessionId: string, patch: Record<string, string>): Promise<Row> {
  for (let tries = 0; tries < 3; tries += 1) {
    const row = await load(ctx, sessionId);
    if (row.status === patch.status) return row;
    try {
      const next = (await ctx.sdk.data.update({
        table: 'sessions',
        id: row.id,
        patch,
        expected_version: row.version,
      })) as Row;
      await ctx.sdk.events.emit('payment.status_changed', { session_id: sessionId, status: text(next, 'status') });
      return next;
    } catch (error) {
      if (codeOf(error) !== 'version_conflict' && codeOf(error) !== 'conflict') throw error;
    }
  }
  throw fail('conflict', `session ${sessionId} kept changing`);
}

function sessionId(input: Record<string, Plain>): string {
  if (typeof input.session_id !== 'string' || input.session_id === '')
    throw fail('bad_input', 'session_id is required');
  return input.session_id;
}

export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async createSession(input, ctx) {
    const amount = typeof input.amount === 'string' ? input.amount : '';
    if (!MINOR.test(amount)) throw fail('bad_input', 'amount must be a string of minor units');
    const suffix = (await ctx.sdk.crypto.random_bytes({ length: 12 })).replace(/[^A-Za-z0-9]/g, 'x');
    const id = `cps_${suffix}`;
    await ctx.sdk.data.insert({
      table: 'sessions',
      row: {
        session_id: id,
        order_id: typeof input.order_id === 'string' ? input.order_id : '',
        status: 'created',
        amount,
        currency: typeof input.currency === 'string' ? input.currency : '',
        captured: '0',
      },
    });
    await note(ctx, 'createSession', id);
    return { session_id: id, status: 'created', client: { session_id: id } };
  },

  async authorize(input, ctx) {
    const id = sessionId(input);
    if (input.token === undefined && input.provider_payload === undefined) {
      throw fail('bad_input', 'a token or a provider_payload is required');
    }
    await load(ctx, id);
    await note(ctx, 'authorize', id);
    await setKnob(ctx, 'authorize_waiting', '1');
    await waitWhile(async () => (await knob(ctx, 'gate')) === 'closed', 'the authorize gate');

    // A session the provider already settled (for example through its webhook) keeps its status.
    let row = await load(ctx, id);
    if (UNPAID.has(text(row, 'status'))) {
      const outcome = (await knob(ctx, 'outcome')) || 'authorized';
      if (outcome === 'declined') {
        await settle(ctx, id, { status: 'declined' });
        return { status: 'declined', code: 'card_declined', redirect_url: null };
      }
      row = await settle(
        ctx,
        id,
        outcome === 'captured' ? { status: 'captured', captured: text(row, 'amount') } : { status: 'authorized' },
      );
    }
    const status = text(row, 'status');
    if (status === 'authorized' || status === 'captured') await setKnob(ctx, 'authorized', '1');
    return { status, code: null, redirect_url: null };
  },

  async completeAction(input, ctx) {
    return { status: text(await load(ctx, sessionId(input)), 'status') };
  },

  async capture(input, ctx) {
    const id = sessionId(input);
    const row = await load(ctx, id);
    await note(ctx, 'capture', id);
    if (row.status === 'captured') return { status: 'captured', captured: text(row, 'captured') };
    if (row.status !== 'authorized') throw fail('bad_input', 'only an authorized session can be captured');
    const amount = typeof input.amount === 'string' ? input.amount : text(row, 'amount');
    if (!MINOR.test(amount) || BigInt(amount) > BigInt(text(row, 'amount'))) {
      throw fail('bad_input', 'capture is more than the authorized amount');
    }
    await settle(ctx, id, { status: 'captured', captured: amount });
    return { status: 'captured', captured: amount };
  },

  async voidPayment(input, ctx) {
    const id = sessionId(input);
    const row = await load(ctx, id);
    await note(ctx, 'voidPayment', id);
    if ((await knob(ctx, 'void_supported')) === '0') throw fail('not_supported', 'this provider cannot void');
    if (row.status === 'captured' || row.status === 'refunded') {
      throw fail('not_supported', 'a captured payment cannot be voided');
    }
    await settle(ctx, id, { status: 'canceled' });
    return { status: 'canceled' };
  },

  async refund(input, ctx) {
    const id = sessionId(input);
    const row = await load(ctx, id);
    await note(ctx, 'refund', id);
    const key = typeof input.refund_key === 'string' ? input.refund_key : '';
    const amount = typeof input.amount === 'string' ? input.amount : '';
    if (key === '' || !MINOR.test(amount)) throw fail('bad_input', 'refund_key and amount are required');
    const known = await ctx.sdk.data.list({ table: 'refunds', where: { refund_key: key }, limit: 1 });
    const earlier = known.items[0];
    if (earlier !== undefined) return { status: text(row, 'status'), refunded: text(earlier, 'amount') };
    if (row.status !== 'captured') throw fail('refund_rejected', 'only a captured session can be refunded');
    if (BigInt(amount) > BigInt(text(row, 'captured'))) {
      throw fail('refund_rejected', 'the refund is more than the captured amount');
    }
    const made = await ctx.sdk.data.insert_if_absent({
      table: 'refunds',
      key: ['refund_key'],
      row: { refund_key: key, amount },
    });
    if (!made.inserted) return { status: text(row, 'status'), refunded: text(made.row, 'amount') };
    await settle(ctx, id, { status: 'refunded' });
    return { status: 'refunded', refunded: amount };
  },

  async getStatus(input, ctx) {
    const id = sessionId(input);
    const row = await load(ctx, id);
    await note(ctx, 'getStatus', id);
    if (
      row.status === 'authorized' &&
      (await knob(ctx, 'block_get_status')) === '1' &&
      (await knob(ctx, 'unblock')) !== '1'
    ) {
      // The window the kill test needs: the provider authorized, the attempt row says so, and no order exists yet.
      // Every caller waits here, the browser call and the one the provider's status event starts alike.
      await setKnob(ctx, 'blocked', '1');
      await waitWhile(async () => (await knob(ctx, 'unblock')) !== '1', 'the status block');
    }
    const fresh = await load(ctx, id);
    return {
      session_id: id,
      order_id: text(fresh, 'order_id'),
      status: text(fresh, 'status'),
      amount: text(fresh, 'amount'),
      currency: text(fresh, 'currency'),
      captured: text(fresh, 'captured'),
    };
  },

  async handleWebhook(input, ctx) {
    const headers = isRecord(input.headers) ? input.headers : {};
    const timestamp = typeof headers['x-fixture-timestamp'] === 'string' ? headers['x-fixture-timestamp'] : '';
    const signature = typeof headers['x-fixture-signature'] === 'string' ? headers['x-fixture-signature'] : '';
    if (timestamp === '' || signature === '') return { status: 401, body_text: '{"error":"missing_signature"}' };
    const body = typeof input.body_text === 'string' ? input.body_text : '';

    // The signature covers the timestamp and the raw body, and is checked before anything is parsed.
    const expected = await ctx.sdk.crypto.hmac({ secret: 'webhook_secret', data_text: `${timestamp}.${body}` });
    if (!(await ctx.sdk.crypto.compare({ a: expected, b: signature }))) {
      return { status: 401, body_text: '{"error":"bad_signature"}' };
    }
    const sent = Number(timestamp);
    if (!Number.isInteger(sent) || Math.abs(Date.now() / 1000 - sent) > WEBHOOK_TOLERANCE_SECONDS) {
      return { status: 401, body_text: '{"error":"stale_event"}' };
    }

    let event: unknown;
    try {
      event = JSON.parse(body);
    } catch {
      return { status: 400, body_text: '{"error":"bad_json"}' };
    }
    if (!isRecord(event)) return { status: 400, body_text: '{"error":"bad_event"}' };
    const { id, session_id: target, status } = event;
    if (typeof id !== 'string' || id === '' || typeof target !== 'string' || typeof status !== 'string') {
      return { status: 400, body_text: '{"error":"bad_event"}' };
    }
    if (!STATUSES.has(status)) return { status: 400, body_text: '{"error":"bad_event"}' };

    for (let tries = 0; tries < 3; tries += 1) {
      let row: Row;
      try {
        row = await load(ctx, target);
      } catch (error) {
        if (codeOf(error) === 'not_found') return { status: 404, body_text: '{"error":"unknown_session"}' };
        throw error;
      }
      const patch = status === 'captured' ? { status, captured: text(row, 'amount') } : { status };
      try {
        await ctx.sdk.data.batch({
          preconditions: [{ kind: 'row_absent', table: 'events', key: { event_id: id } }],
          operations: [
            { op: 'insert', table: 'events', row: { event_id: id } },
            { op: 'update', table: 'sessions', id: row.id, patch, expected_version: row.version },
          ],
        });
      } catch (error) {
        if (codeOf(error) === 'precondition_failed') return { status: 200, body_text: '{"duplicate":true}' };
        if (codeOf(error) === 'version_conflict' || codeOf(error) === 'conflict') continue;
        throw error;
      }
      await ctx.sdk.events.emit('payment.status_changed', { session_id: target, status });
      return { status: 200, body_text: '{"duplicate":false}' };
    }
    throw fail('conflict', 'the session kept changing');
  },

  async postControl(request, ctx) {
    const body = isRecord(request.body) ? request.body : {};
    const set = body.set;
    if (!isRecord(set)) throw fail('bad_input', 'body.set must be an object of strings');
    for (const [name, value] of Object.entries(set)) {
      if (typeof value !== 'string') throw fail('bad_input', `knob ${name} must be a string`);
      await setKnob(ctx, name, value);
    }
    return { status: 200, body: { ok: true } };
  },
};
