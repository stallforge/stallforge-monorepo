// A system store over the database slot: the same interface as the SQLite store (exec, run, get, all, transaction,
// close), so identity, audit, settings, vault and loader code run unchanged on either engine. SQL uses ? placeholders;
// the plugin turns them into numbered ones. Every value crossing the slot is plain data, so a transaction is an id.
// This is the only file that knows the handler names and the shape of their inputs and answers.
import { AsyncLocalStorage } from 'node:async_hooks';
import { StoreError } from '../store/errors.mjs';

const context = new AsyncLocalStorage();
const BUSY_STATES = new Set(['55P03', '40001', '40P01']);
const BUSY_REASONS = new Set(['lock_timeout', 'serialization', 'deadlock']);
const CONSTRAINT_REASONS = new Set(['foreign_key', 'not_nullable', 'out_of_range']);
// Keep concurrent provider transactions under the database plugin's open-transaction caps (20 global, 5 per plugin).
const SYSTEM_TX_CONCURRENCY = 12;
const PLUGIN_TX_CONCURRENCY = 4;

/** Turns a slot error into a StoreError. The plugin names the cause in details.reason, and the state when it has one. */
export function mapSlotError(error) {
  if (error instanceof StoreError) return error;
  const message = String(error?.message ?? error);
  const state = String(error?.details?.sqlstate ?? error?.sqlstate ?? '');
  const reason = String(error?.details?.reason ?? '');
  if (state === '23505' || reason === 'unique') return new StoreError('store_unique', message, { cause: error });
  if (state.startsWith('23') || CONSTRAINT_REASONS.has(reason)) {
    return new StoreError('store_constraint', message, { cause: error });
  }
  if (BUSY_STATES.has(state) || BUSY_REASONS.has(reason))
    return new StoreError('store_busy', message, { cause: error });
  if (error?.code === 'unavailable') return new StoreError('store_unavailable', message, { cause: error });
  return new StoreError('store_failed', message, { cause: error });
}

export function encodeParams(params) {
  if (!Array.isArray(params)) throw new StoreError('store_misuse', 'parameters must be an array');
  return params.map((value, index) => {
    if (value === null || typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'bigint') return value.toString();
    const kind = value === undefined ? 'undefined' : typeof value;
    throw new StoreError(
      'store_misuse',
      `parameter ${index + 1} is ${kind}; pass null, text, a finite number or a bigint`,
    );
  });
}

const plain = (row) => (row === undefined || row === null ? null : { ...row });

// Every answer carries rows and row_count; the mode picks what the caller sees.
function decode(mode, out) {
  const rows = Array.isArray(out?.rows) ? out.rows : [];
  if (mode === 'one') return plain(rows[0]);
  if (mode === 'all') return rows.map(plain);
  return { changes: Number(out?.row_count ?? 0) };
}

/**
 * @param {{
 *   call?: (handler: string, input: object, options?: { timeoutMs?: number }) => Promise<any>,
 *   connection?: object | null,
 *   role?: 'runtime' | 'owner',
 *   plugin?: string,
 *   onHookError?: (error: unknown) => void,
 * }} [options]
 */
export async function createProviderStore(options = {}) {
  const { call, connection, role = 'runtime', plugin = '_', onHookError = () => {} } = options;
  if (typeof call !== 'function') throw new StoreError('store_misuse', 'a provider store needs call(handler, input)');
  if (connection === undefined) {
    throw new StoreError('store_misuse', 'a provider store needs a connection descriptor (or null when call binds it)');
  }
  if (role !== 'runtime' && role !== 'owner') throw new StoreError('store_misuse', 'role must be runtime or owner');
  if (typeof plugin !== 'string' || plugin === '') {
    throw new StoreError('store_misuse', 'plugin must be a non-empty string');
  }
  const bound = connection === null ? { plugin } : { connection, plugin };
  const maxConcurrent = plugin === '_' ? SYSTEM_TX_CONCURRENCY : PLUGIN_TX_CONCURRENCY;
  let closed = false;
  let activeTransactions = 0;
  /** @type {Array<() => void>} */
  const waiters = [];
  const open = new Set();
  const acquire = () => {
    if (activeTransactions < maxConcurrent) {
      activeTransactions += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  };
  const release = () => {
    const next = waiters.shift();
    if (next !== undefined) next();
    else activeTransactions -= 1;
  };
  const send = async (handler, input) => {
    try {
      return await call(handler, input);
    } catch (error) {
      throw mapSlotError(error);
    }
  };
  const guard = () => {
    if (closed) throw new StoreError('store_closed', 'the system store is closed');
  };
  const inside = () => {
    const active = context.getStore();
    return active !== undefined && active.owner === store && active.live;
  };
  const outside =
    (name, mode) =>
    async (sql, params = []) => {
      if (inside()) {
        throw new StoreError(
          'store_misuse',
          `store.${name} was called inside a transaction; use the transaction handle`,
        );
      }
      guard();
      return decode(mode, await send('query', { ...bound, role, sql, params: encodeParams(params), mode }));
    };

  async function transaction(fn, options = {}) {
    if (inside()) {
      throw new StoreError('store_misuse', 'nested transactions are not supported; pass the transaction handle down');
    }
    guard();
    await acquire();
    const hooks = [];
    let value;
    try {
      guard();
      const begun = await send('begin', {
        ...bound,
        role,
        ...(options.scope !== undefined ? { scope: options.scope } : {}),
      });
      const id = begun?.tx;
      if (typeof id !== 'string' || id === '') {
        throw new StoreError('store_failed', 'the database provider did not return a transaction id');
      }
      open.add(id);
      const state = { owner: store, live: true };
      const query =
        (mode) =>
        async (sql, params = []) => {
          if (!state.live) throw new StoreError('store_closed', 'the transaction is finished');
          return decode(
            mode,
            await send('tx_query', { ...bound, role, tx: id, sql, params: encodeParams(params), mode }),
          );
        };
      const tx = Object.freeze({
        inTransaction: true,
        exec: async (sql) => {
          await query('run')(sql, []);
        },
        run: query('run'),
        get: query('one'),
        all: query('all'),
        afterCommit(hook) {
          if (!state.live) throw new StoreError('store_closed', 'the transaction is finished');
          hooks.push(hook);
        },
      });
      try {
        value = await context.run(state, () => fn(tx));
        await send('commit', { ...bound, role, tx: id });
      } catch (error) {
        state.live = false;
        await send('rollback', { ...bound, role, tx: id }).catch(() => undefined);
        open.delete(id);
        throw error;
      }
      state.live = false;
      open.delete(id);
    } finally {
      release();
    }
    for (const hook of hooks) {
      try {
        await hook();
      } catch (error) {
        store.hookFailures += 1;
        onHookError(error);
      }
    }
    return value;
  }

  const probe = await send('query', {
    ...bound,
    role,
    sql: "SELECT current_setting('server_version') AS version",
    params: [],
    mode: 'one',
  });
  const exec = outside('exec', 'run');
  const store = {
    kind: 'postgres',
    info: { engine: 'postgres', version: decode('one', probe)?.version ?? null },
    hookFailures: 0,
    openTransactions: () => open.size,
    exec: async (sql) => {
      await exec(sql, []);
    },
    run: outside('run', 'run'),
    get: outside('get', 'one'),
    all: outside('all', 'all'),
    transaction,
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled([...open].map((id) => send('rollback', { ...bound, role, tx: id })));
      open.clear();
      try {
        await send('close', {});
      } catch (error) {
        // Shutdown may deactivate the database plugin before the store closes; treat that as done.
        if (/** @type {{ code?: string }} */ (error)?.code !== 'store_unavailable') throw error;
      }
    },
  };
  return store;
}
