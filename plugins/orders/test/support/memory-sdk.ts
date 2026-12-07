// In-memory SDK double for orders unit tests. Data uses the contract reference store so
// version_is preconditions and batches match the real host semantics.
import { createHash } from 'node:crypto';
import { createReferenceStore } from '#contracts/src/data-api/reference-store.mjs';
import { createReferenceNumbers } from '#contracts/src/numbers/reference-series.mjs';
import type { OrdersSdk, Row } from '../../src/transitions.ts';

type Fn = (input: Record<string, unknown>) => unknown | Promise<unknown>;
type Manifest = {
  name: string;
  tables?: {
    name: string;
    columns: { name: string; type: string; nullable?: boolean }[];
    unique?: string[][];
    indexes?: { columns: string[] }[];
  }[];
  settings?: { key: string; default?: string | number | boolean }[];
  states?: Record<string, { add?: string[]; transitions?: { from: string; to: string }[] }>;
};
type SeriesDef = {
  name: string;
  prefix?: string;
  include_year: boolean;
  pad_width: number;
  start: number;
  scope_level: 'store' | 'tenant';
};

const coded = (code: string, message: string, details: Record<string, unknown> | null = null) =>
  Object.assign(new Error(message), { code, details });

export const SCOPE = { tenant: 't1', store: 's1' };

export function memorySdk(options: {
  plugin: string;
  manifests: Manifest[];
  settings?: Record<string, string | number | boolean>;
  seriesDefs?: SeriesDef[];
  slots?: Record<string, Record<string, Fn>>;
  services?: Record<string, Record<string, Fn>>;
}) {
  const own = options.manifests.find((manifest) => manifest.name === options.plugin);
  if (!own) throw new Error(`no manifest for ${options.plugin}`);
  const store = createReferenceStore();
  store.declare(options.plugin, own.tables ?? []);
  const numbers = createReferenceNumbers();
  for (const def of options.seriesDefs ?? []) numbers.define(SCOPE, def);
  const emitted: { name: string; payload: unknown }[] = [];
  const subscriptions: { name: string; handler: string }[] = [];
  const audit: { action: string; target?: string; details?: unknown }[] = [];
  const calls: { kind: 'slot' | 'service'; target: string; name: string; input: unknown }[] = [];
  const orderWrites: { op: string; via?: string }[] = [];

  const noteOrders = (op: string, input: unknown) => {
    const body = input as { table?: string; operations?: { table?: string; op?: string }[] };
    if (body?.table === 'orders') {
      orderWrites.push({ op, via: (globalThis as { __orders_write_via__?: string }).__orders_write_via__ });
    }
    if (op === 'batch' && Array.isArray(body?.operations)) {
      for (const step of body.operations) {
        if (step.table === 'orders') {
          orderWrites.push({
            op: String(step.op ?? 'batch'),
            via: (globalThis as { __orders_write_via__?: string }).__orders_write_via__,
          });
        }
      }
    }
  };

  const exec = async (op: string, input: unknown) => {
    noteOrders(op, input);
    return store.execute(SCOPE, options.plugin, op, input);
  };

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
    numbers: {
      allocate: async (input: unknown) => numbers.allocate(SCOPE, input),
      void: async (input: unknown) => numbers.void(SCOPE, input),
    },
    settings: {
      get: async (key: string) =>
        options.settings?.[key] ?? own.settings?.find((item) => item.key === key)?.default ?? null,
    },
    events: {
      emit: async (name: string, payload?: unknown) => {
        emitted.push({ name, payload });
        return { delivered: 0 };
      },
      on: async (name: string, handler: string) => {
        subscriptions.push({ name, handler });
        return null;
      },
    },
    audit: {
      record: async (input: { action: string; target?: string; details?: unknown }) => {
        audit.push(input);
        return { recorded: true as const };
      },
    },
    states: {
      check: async ({ dimension, from, to }: { dimension: string; from: string; to: string }) => {
        const stateRe = /^[a-z][a-z0-9_]{0,40}$/;
        if (typeof from !== 'string' || !stateRe.test(from) || typeof to !== 'string' || !stateRe.test(to)) {
          throw coded('bad_input', 'from and to must be valid state names', { reason: 'bad_state' });
        }
        const machines = options.manifests.map((m) => m.states?.[dimension]).filter((m) => m !== undefined);
        const known = new Set(machines.flatMap((m) => m?.add ?? []));
        const pairs = machines.flatMap((m) => m?.transitions ?? []);
        if (known.has(from) && known.has(to) && pairs.some((p) => p.from === from && p.to === to)) {
          return { allowed: true as const };
        }
        const next = [...new Set(pairs.filter((p) => p.from === from).map((p) => p.to))].sort();
        throw coded('conflict', `${dimension} cannot move from ${from} to ${to}`, { from, to, allowed: next });
      },
    },
    slots: {
      call: async (input: { slot: string; handler: string; input: unknown; provider?: string }) => {
        const handler = options.slots?.[input.provider ?? '']?.[input.handler];
        if (!handler) {
          throw coded('not_found', `no ${input.slot} provider ${input.provider} handler ${input.handler}`);
        }
        calls.push({ kind: 'slot', target: input.provider ?? '', name: input.handler, input: input.input });
        return structuredClone(await handler(structuredClone(input.input) as Record<string, unknown>));
      },
    },
    plugins: {
      call: async (input: { plugin: string; service: string; input: unknown }) => {
        const handler = options.services?.[input.plugin]?.[input.service];
        if (!handler) throw coded('not_found', `no service ${input.plugin}.${input.service}`);
        calls.push({ kind: 'service', target: input.plugin, name: input.service, input: input.input });
        return structuredClone(await handler(structuredClone(input.input) as Record<string, unknown>));
      },
    },
    crypto: {
      sha256: async (input: { data_text?: string; data_base64?: string }) => {
        if (typeof input?.data_text === 'string' && input.data_base64 === undefined) {
          return createHash('sha256').update(Buffer.from(input.data_text, 'utf8')).digest('hex');
        }
        if (typeof input?.data_base64 === 'string' && input.data_text === undefined) {
          return createHash('sha256').update(Buffer.from(input.data_base64, 'base64')).digest('hex');
        }
        throw coded('bad_shape', 'crypto.sha256 requires data_text or data_base64');
      },
    },
  } as unknown as OrdersSdk;

  const defaults: Record<string, unknown> = {
    text: 'x',
    integer: 0,
    bigint_string: '0',
    money: '0',
    boolean: false,
    json: {},
    timestamp_iso: '2030-01-01T00:00:00.000Z',
  };

  return {
    sdk,
    store,
    numbers,
    emitted,
    subscriptions,
    audit,
    calls,
    orderWrites,
    count: (table: string) => store.rowCount(SCOPE, options.plugin, table),
    async seed(table: string, overrides: Record<string, unknown> = {}) {
      const declared = own.tables?.find((item) => item.name === table);
      if (!declared) throw new Error(`table ${table} is not in the manifest`);
      const row: Record<string, unknown> = {};
      for (const column of declared.columns) {
        if (!column.nullable) row[column.name] = defaults[column.type];
      }
      return (await store.execute(SCOPE, options.plugin, 'insert', {
        table,
        row: { ...row, ...overrides },
      })) as Row;
    },
  };
}

export type MemorySdk = ReturnType<typeof memorySdk>;
