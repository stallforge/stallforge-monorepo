import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePluginDir } from '#sdk/testkit';

const pluginsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export type StubService = {
  name: string;
  defaultAnswer?: unknown;
};

type RealManifest = {
  name: string;
  version: string;
  services?: Array<{ name: string; handler: string }>;
};

function readManifest(pluginName: string): RealManifest {
  return JSON.parse(fs.readFileSync(path.join(pluginsRoot, pluginName, 'plugin.json'), 'utf8')) as RealManifest;
}

function escapeJs(value: unknown): string {
  return JSON.stringify(value);
}

/** Builds a stub plugin dir that records every service call and returns canned answers. */
export function stubPlugin(input: { name: string; version: string; services: StubService[] }): string {
  const serviceNames = input.services.map((item) => item.name);
  const defaults: Record<string, unknown> = {};
  for (const item of input.services) {
    if (item.defaultAnswer !== undefined) defaults[item.name] = item.defaultAnswer;
  }

  const handlersSrc = serviceNames
    .map(
      (name) => `
async function ${toHandlerName(name)}(input, ctx) {
  return recordCall(ctx, ${escapeJs(name)}, input);
}`,
    )
    .join('\n');

  const handlersMap = serviceNames.map((name) => `  ${escapeJs(name)}: ${toHandlerName(name)},`).join('\n');

  const indexJs = `
const defaults = ${escapeJs(defaults)};
const answers = { ...defaults };

const sequenceIndex = Object.create(null);

async function recordCall(ctx, service, input) {
  await ctx.sdk.data.insert({ table: 'calls', row: { service, payload: input ?? null } });
  const answer = answers[service];
  if (answer && typeof answer === 'object' && answer.__throw) {
    throw Object.assign(new Error(String(answer.message ?? service)), {
      code: answer.code ?? 'bad_input',
      details: answer.details ?? null,
    });
  }
  if (answer && typeof answer === 'object' && Array.isArray(answer.__sequence)) {
    const index = sequenceIndex[service] ?? 0;
    sequenceIndex[service] = index + 1;
    const page = answer.__sequence[Math.min(index, answer.__sequence.length - 1)];
    return page === undefined ? null : page;
  }
  return answer === undefined ? null : answer;
}

async function listCalls(_input, ctx) {
  const items = [];
  let cursor = null;
  for (;;) {
    const listed = await ctx.sdk.data.list({
      table: 'calls',
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    for (const row of listed.items) items.push({ service: row.service, payload: row.payload });
    if (!listed.next_cursor) break;
    cursor = listed.next_cursor;
  }
  return { items };
}

async function setAnswer(input) {
  if (!input || typeof input.service !== 'string') {
    throw Object.assign(new Error('service is required'), { code: 'bad_input' });
  }
  answers[input.service] = input.answer;
  return { ok: true };
}

${handlersSrc}

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
${handlersMap}
  listCalls,
  setAnswer,
};
`;

  return makePluginDir({
    manifest: {
      manifest_version: 0,
      name: input.name,
      version: input.version,
      license: 'Apache-2.0',
      type: input.name,
      sdk: '^0.4.0',
      entry: 'index.js',
      capabilities: ['data:own'],
      tables: [
        {
          name: 'calls',
          columns: [
            { name: 'service', type: 'text' },
            { name: 'payload', type: 'json', nullable: true },
          ],
        },
      ],
      services: input.services.map((item) => ({ name: item.name, handler: item.name })),
    },
    files: { 'index.js': indexJs },
  });
}

function toHandlerName(service: string): string {
  return `svc_${service.replace(/[^a-zA-Z0-9]/g, '_')}`;
}

/** Stub dirs built from the real orders, cart and notification-templates service lists. */
export function dependencyStubs(): { orders: string; cart: string; notifications: string } {
  const ordersManifest = readManifest('orders');
  const cartManifest = readManifest('cart');
  const notificationsManifest = readManifest('notification-templates');

  const ordersServices = (ordersManifest.services ?? []).map((item) => item.name);
  const cartServices = (cartManifest.services ?? []).map((item) => item.name);
  const notificationServices = (notificationsManifest.services ?? []).map((item) => item.name);

  return {
    orders: stubPlugin({
      name: 'orders',
      version: ordersManifest.version,
      services: ordersServices.map((name) => ({
        name,
        defaultAnswer:
          name === 'list_by_customer'
            ? { items: [], next_cursor: null }
            : name === 'claim_guest_orders'
              ? { claimed_count: 0, order_ids: [] }
              : name === 'get_order_for_customer'
                ? { order: { id: 'ord_stub' } }
                : { ok: true },
      })),
    }),
    cart: stubPlugin({
      name: 'cart',
      version: cartManifest.version,
      services: cartServices.map((name) => ({
        name,
        defaultAnswer: name === 'merge_cart' ? { cart_id: 'cart_customer', merged_count: 1 } : { ok: true },
      })),
    }),
    notifications: stubPlugin({
      name: 'notification-templates',
      version: notificationsManifest.version,
      services: notificationServices.map((name) => ({
        name,
        defaultAnswer: name === 'queue_notification' ? { queued: true } : { ok: true },
      })),
    }),
  };
}

export function requiredServices(): {
  customers: string[];
  orders: string[];
  cart: string[];
  notifications: string[];
} {
  return {
    customers: [
      'create_customer',
      'get_customer',
      'find_by_email',
      'update_customer',
      'list_addresses',
      'save_address',
      'delete_address',
    ],
    orders: ['list_by_customer', 'get_order_for_customer', 'claim_guest_orders'],
    cart: ['merge_cart'],
    notifications: ['queue_notification'],
  };
}
