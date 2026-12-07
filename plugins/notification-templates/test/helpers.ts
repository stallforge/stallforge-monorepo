import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { baseManifest, makePluginDir } from '#sdk/testkit';

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const notificationLocalDir = path.resolve(pluginDir, '../notification-local');

type AuditEntry = { plugin: string; action: string; outcome: string; details: unknown };
export type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
  runJob: (plugin: string, id: string) => Promise<unknown>;
};
export type FakeHost = {
  invoke: (plugin: string, method: string, args: unknown[]) => Promise<Record<string, any>>;
  setScope: (scope: { tenant: string; store: string }) => void;
};

export function fakeOf(host: Host): FakeHost {
  return (host as unknown as { host: FakeHost }).host;
}

const ORDERS_ENTRY = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async getOrderNotificationView(input) {
    const id = input?.order_id;
    if (id !== 'o1') {
      const err = new Error('not found');
      err.code = 'not_found';
      throw err;
    }
    return {
      order: {
        id: 'o1',
        number: '1001',
        email: 'buyer@example.test',
        customer_id: 'c1',
        currency: 'INR',
        total: '123450',
        placed_at: '2026-01-01T00:00:00.000Z',
      },
    };
  },
};
`;

const CUSTOMERS_ENTRY = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async findByEmail(input) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (email === 'buyer@example.test' || email === 'guest@example.test') {
      return { customer: null };
    }
    return { customer: null };
  },
};
`;

export function ordersStubDir() {
  return makePluginDir({
    manifest: baseManifest({
      name: 'orders',
      version: '0.2.0',
      type: 'orders',
      entry: 'index.mjs',
      capabilities: [],
      services: [{ name: 'get_order_notification_view', handler: 'getOrderNotificationView' }],
    }),
    files: { 'index.mjs': ORDERS_ENTRY },
  });
}

export function customersStubDir() {
  return makePluginDir({
    manifest: baseManifest({
      name: 'customers',
      version: '0.2.0',
      type: 'customers',
      entry: 'index.mjs',
      capabilities: [],
      services: [{ name: 'find_by_email', handler: 'findByEmail' }],
    }),
    files: { 'index.mjs': CUSTOMERS_ENTRY },
  });
}

export function emailStubDir() {
  const entry = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async describe() { return { channels: ['email'] }; },
  async send(input, ctx) {
    const mode = await ctx.sdk.settings.get('mode');
    await ctx.sdk.data.insert({
      table: 'calls',
      row: {
        channel: String(input.channel ?? ''),
        to: String(input.to ?? ''),
        subject: input.subject == null ? null : String(input.subject),
        body_text: String(input.body_text ?? ''),
        body_html: input.body_html == null ? null : String(input.body_html),
        keys: JSON.stringify(Object.keys(input).sort()),
      },
    });
    if (mode === 'fail') return { message_id: 'm-fail', status: 'failed' };
    if (mode === 'bad_input') {
      const err = new Error('bad');
      err.code = 'bad_input';
      throw err;
    }
    if (mode === 'unavailable') {
      const err = new Error('down');
      err.code = 'unavailable';
      throw err;
    }
    if (mode === 'rate_limited') {
      const err = new Error('slow');
      err.code = 'rate_limited';
      throw err;
    }
    if (mode === 'throw_unconfigured') {
      const err = new Error('missing config');
      err.code = 'not_configured';
      throw err;
    }
    return { message_id: 'm-ok', status: 'sent' };
  },
  async getStatus() { return { status: 'sent', reason: null }; },
  async countCalls(_input, ctx) {
    const page = await ctx.sdk.data.list({ table: 'calls', limit: 200 });
    return { count: page.items.length, items: page.items };
  },
};
`;
  return makePluginDir({
    manifest: baseManifest({
      name: 'email-stub',
      version: '0.1.0',
      type: 'notification-stub',
      entry: 'index.mjs',
      capabilities: ['data:own', 'settings:read'],
      settings: [
        {
          key: 'mode',
          type: 'enum',
          values: ['ok', 'fail', 'bad_input', 'unavailable', 'rate_limited', 'throw_unconfigured'],
          default: 'ok',
          label: 'Stub mode',
        },
      ],
      slots: [{ slot: 'notification', mode: 'exclusive', scope_value: 'email' }],
      tables: [
        {
          name: 'calls',
          columns: [
            { name: 'channel', type: 'text' },
            { name: 'to', type: 'text' },
            { name: 'subject', type: 'text', nullable: true },
            { name: 'body_text', type: 'text' },
            { name: 'body_html', type: 'text', nullable: true },
            { name: 'keys', type: 'text' },
          ],
          indexes: [{ columns: ['channel'] }],
        },
      ],
    }),
    files: { 'index.mjs': entry },
  });
}

export function engineStubDir(fail = false) {
  const entry = fail
    ? `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async render() {
    const err = new Error('engine down');
    err.code = 'unavailable';
    throw err;
  },
  async validate() { return { valid: true, errors: [] }; },
};
`
    : `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async render(input) {
    return { output: 'SLOT:' + String(input.template), escaped: true };
  },
  async validate() { return { valid: true, errors: [] }; },
};
`;
  return makePluginDir({
    manifest: baseManifest({
      name: 'engine-stub',
      version: '0.1.0',
      type: 'template-engine',
      entry: 'index.mjs',
      capabilities: [],
      slots: [{ slot: 'template-engine', mode: 'exclusive' }],
    }),
    files: { 'index.mjs': entry },
  });
}

export async function withStack(
  options: { email?: boolean; local?: boolean; engine?: 'ok' | 'fail' | false } = {},
  run: (host: Host) => Promise<void>,
) {
  const host = (await createTestkitAdapter().create()) as Host;
  try {
    const dirs = [ordersStubDir(), customersStubDir()];
    if (options.local) dirs.push(notificationLocalDir);
    if (options.email !== false) dirs.push(emailStubDir());
    if (options.engine === 'ok') dirs.push(engineStubDir(false));
    if (options.engine === 'fail') dirs.push(engineStubDir(true));
    dirs.push(pluginDir);
    for (const dir of dirs) {
      const loaded = await host.load(dir);
      assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    }
    await run(host);
  } finally {
    await host.close();
  }
}

export async function queueMail(
  host: Host,
  input: Record<string, unknown>,
): Promise<{ outbox_id: string; body_null: boolean; replayed: boolean }> {
  return (await host.callHandler('notification-templates', 'queueNotificationService', input)) as {
    outbox_id: string;
    body_null: boolean;
    replayed: boolean;
  };
}

export async function outboxDetail(host: Host, id: string) {
  const res = await host.callRoute('notification-templates', {
    method: 'GET',
    path: `/notification-outbox/${id}`,
    params: { id },
    query: {},
    headers: {},
    body: null,
  });
  return { status: res.status, body: res.body as Record<string, unknown> };
}
