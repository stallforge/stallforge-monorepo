// In-memory SDK double for outbound-webhooks unit tests. Data uses the contract reference store so
// guarded adjustments, unique keys, and cursors match host semantics. The network and crypto doubles
// are stand-ins for host services that cannot run inside a plugin test; the runtime end-to-end test
// runs this same plugin against the real host network guard and real crypto area as the contract check.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { createReferenceStore } from '#contracts/src/data-api/reference-store.mjs';
import type { FetchInit, FetchResult, Plain, PluginContext, Sdk } from '#sdk';

type Row = Record<string, Plain> & { id: string; version: number; created_at: string; updated_at: string };
type NetworkReply = FetchResult | { throws: { code: string; message?: string } };
type NetworkOption =
  | NetworkReply[]
  | 'always-500'
  | ((url: string, init?: FetchInit) => NetworkReply | Promise<NetworkReply>);

type SettingDecl = { key: string; type: string; default?: string | number | boolean };
type ManifestLike = {
  name: string;
  version: string;
  events?: { subscribes?: string[]; emits?: string[] };
  settings?: SettingDecl[];
  tables?: {
    name: string;
    columns: { name: string; type: string; nullable?: boolean }[];
    unique?: string[][];
    indexes?: { columns: string[] }[];
  }[];
};

const manifest = JSON.parse(fs.readFileSync(new URL('../../plugin.json', import.meta.url), 'utf8')) as ManifestLike;

export const SCOPE = { tenant: 't1', store: 's1' };

const coded = (code: string, message: string, details: Record<string, unknown> | null = null) =>
  Object.assign(new Error(message), { code, details });

function bytesOf(input: { data_text?: string; data_base64?: string }): Buffer {
  if ((input.data_text === undefined) === (input.data_base64 === undefined)) {
    throw coded('bad_input', 'give exactly one of data_text and data_base64');
  }
  if (input.data_text !== undefined) return Buffer.from(input.data_text, 'utf8');
  return Buffer.from(input.data_base64 ?? '', 'base64');
}

export function memorySdk(
  options: {
    settings?: Record<string, string | number | boolean | null>;
    secrets?: Record<string, string>;
    network?: NetworkOption;
  } = {},
) {
  const store = createReferenceStore();
  store.declare(manifest.name, manifest.tables ?? []);
  const secrets = options.secrets ?? {};
  const settings = new Map<string, string | number | boolean | null>(Object.entries(options.settings ?? {}));
  const fetched: { url: string; init: FetchInit }[] = [];
  const emitted: { name: string; payload: Plain }[] = [];
  const subscribed: { name: string; handler: string }[] = [];
  const audit: { action: string; target?: string; details?: Plain }[] = [];
  const queue = Array.isArray(options.network) ? [...options.network] : null;

  const settingMap = new Map((manifest.settings ?? []).map((s) => [s.key, s]));
  const subAllowed = new Set(manifest.events?.subscribes ?? []);
  const emitAllowed = new Set(manifest.events?.emits ?? []);

  const exec = async (op: string, input: unknown) => store.execute(SCOPE, manifest.name, op, input);

  const sdk = {
    data: {
      get: (input: unknown) => exec('get', input),
      list: (input: unknown) => exec('list', input),
      insert: (input: unknown) => exec('insert', input),
      insert_if_absent: (input: unknown) => exec('insert_if_absent', input),
      update: (input: unknown) => exec('update', input),
      delete: (input: unknown) => exec('delete', input),
      batch: (input: unknown) => exec('batch', input),
      adjust: (input: unknown) => exec('adjust', input),
    },
    settings: {
      get: async (key: string) => {
        const decl = settingMap.get(key);
        if (!decl) throw coded('unknown_setting', `${key} is not a declared setting`);
        if (decl.type === 'secret') throw coded('secret_not_readable', `${key} is a secret setting`);
        if (settings.has(key)) return settings.get(key) ?? null;
        return decl.default ?? null;
      },
    },
    crypto: {
      hmac: async (input: {
        secret: string;
        data_text?: string;
        data_base64?: string;
        encoding?: 'hex' | 'base64';
      }) => {
        const decl = settingMap.get(input.secret);
        if (decl?.type !== 'secret') throw coded('unknown_setting', `${input.secret} is not a secret setting`);
        const key = secrets[input.secret];
        if (typeof key !== 'string' || key === '') {
          throw coded('secret_not_set', `secret ${input.secret} is not set`);
        }
        return createHmac('sha256', key)
          .update(bytesOf(input))
          .digest(input.encoding ?? 'hex');
      },
      sha256: async (input: { data_text?: string; data_base64?: string }) =>
        createHash('sha256').update(bytesOf(input)).digest('hex'),
      random_bytes: async (input: { length: number }) => randomBytes(input.length).toString('base64'),
      compare: async (input: { a: string; b: string }) => {
        const da = createHash('sha256').update(input.a).digest();
        const db = createHash('sha256').update(input.b).digest();
        return timingSafeEqual(da, db);
      },
    },
    network: {
      fetch: async (url: string, init: FetchInit = {}): Promise<FetchResult> => {
        fetched.push({ url, init: structuredClone(init) });
        await Promise.resolve();
        let reply: NetworkReply;
        if (options.network === 'always-500') {
          reply = { status: 500, headers: {}, body_text: 'server error secret-echo' };
        } else if (typeof options.network === 'function') {
          reply = await options.network(url, init);
        } else if (queue !== null) {
          reply = queue.shift() ?? { status: 200, headers: {}, body_text: '' };
        } else {
          reply = { status: 200, headers: {}, body_text: '' };
        }
        if ('throws' in reply) {
          throw coded(reply.throws.code, reply.throws.message ?? reply.throws.code);
        }
        return reply;
      },
    },
    events: {
      on: async (name: string, handler: string) => {
        if (!subAllowed.has(name)) throw coded('event_not_declared', `${name} is not in events.subscribes`);
        subscribed.push({ name, handler });
        return null;
      },
      emit: async (name: string, payload: Plain = null) => {
        if (!emitAllowed.has(name)) throw coded('event_not_declared', `${name} is not in events.emits`);
        emitted.push({ name, payload: structuredClone(payload) });
        return { delivered: 0 };
      },
    },
    audit: {
      record: async (input: { action: string; target?: string; details?: Plain }) => {
        audit.push(structuredClone(input));
        return { recorded: true as const };
      },
    },
  } as unknown as Sdk;

  const ctx: PluginContext = {
    sdk,
    plugin: { name: manifest.name, version: manifest.version },
  };

  return {
    sdk,
    ctx,
    store,
    fetched,
    emitted,
    subscribed,
    audit,
    setSetting: (key: string, value: string | number | boolean | null) => settings.set(key, value),
    setSecret: (key: string, value: string | null) => {
      if (value === null) delete secrets[key];
      else secrets[key] = value;
    },
    rows: async (table: string): Promise<Row[]> => {
      const out: Row[] = [];
      let cursor: string | null = null;
      do {
        const page = (await sdk.data.list({ table, limit: 200, cursor })) as {
          items: Row[];
          next_cursor: string | null;
        };
        out.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      return out;
    },
  };
}

export async function seedEndpoint(
  m: ReturnType<typeof memorySdk>,
  overrides: Partial<{
    url: string;
    description: string | null;
    event_types: string[];
    active: boolean;
    api_version: string;
    disabled_at: string | null;
    disabled_reason: string | null;
  }> = {},
): Promise<Row> {
  return (await m.sdk.data.insert({
    table: 'webhook_endpoints',
    row: {
      url: 'https://hooks.example.test/in',
      description: null,
      event_types: ['order.placed'],
      active: true,
      api_version: '1',
      disabled_at: null,
      disabled_reason: null,
      ...overrides,
    },
  })) as Row;
}
