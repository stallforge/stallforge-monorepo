// Reference plugin for the database slot: an in-memory answer for every handler of the 0.3.0 shape. Tables are kept
// per plugin and scope. Of the data operations it supports insert, get and adjust (enough for the cases; the rules
// allow a reference plugin to refuse the others). Queries answer only `SELECT 1 AS one`. No connection is made: the
// connection descriptor is checked and never echoed.
const MAX_MINOR = 9223372036854775807n;
const tables = new Map(); // plugin.table -> { columns: Map(name -> { type, nullable }) }
const rowsByKey = new Map(); // scope|plugin|table -> Map(id -> row)
const transactions = new Set();
let counter = 0;
let txCounter = 0;

const fail = (code, message) => Object.assign(new Error(message), { code });
const ONE = /^\s*select\s+1\s+as\s+one\s*;?\s*$/i;

function checkConnection(connection) {
  if (connection === undefined) return;
  let host;
  try {
    host = new URL(connection.runtime_url).hostname;
  } catch {
    throw fail('bad_input', 'the connection descriptor does not hold a usable address');
  }
  if (connection.tls_mode === 'encrypted-unverified' && connection.acknowledge_unverified !== true)
    throw fail('bad_input', 'an unverified connection needs acknowledge_unverified');
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
  if (connection.tls_mode === 'plain-local' && !loopback && connection.local !== true)
    throw fail('bad_input', 'a plain connection is allowed only to a loopback address');
}

function answerQuery({ sql, mode }) {
  if (typeof sql !== 'string' || !ONE.test(sql))
    throw fail('bad_input', 'this reference plugin answers only the statement SELECT 1 AS one');
  if (mode === 'run') return { rows: [], row_count: 0 };
  return { rows: [{ one: 1 }], row_count: 1 };
}

function rowsOf(scope, plugin, table) {
  const key = `${scope.tenant_id}|${scope.store_id}|${plugin}|${table}`;
  if (!rowsByKey.has(key)) rowsByKey.set(key, new Map());
  return rowsByKey.get(key);
}

function compare(type, a, b) {
  if (type === 'bigint_string' || type === 'money') return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

function holds(op, order) {
  if (op === 'eq') return order === 0;
  if (op === 'ne') return order !== 0;
  if (op === 'gt') return order > 0;
  if (op === 'gte') return order >= 0;
  if (op === 'lt') return order < 0;
  return order <= 0;
}

function adjust(meta, rows, input) {
  const add = input.add ?? {};
  const set = input.set ?? {};
  for (const name of Object.keys(add)) {
    const column = meta.columns.get(name);
    if (!column) throw fail('bad_input', `column ${name} is not declared`);
    if (!['integer', 'bigint_string', 'money'].includes(column.type))
      throw fail('bad_input', `column ${name} is not numeric`);
    if (name in set) throw fail('bad_input', `column ${name} is in both add and set`);
  }
  for (const name of Object.keys(set))
    if (!meta.columns.has(name)) throw fail('bad_input', `column ${name} is not declared`);
  const found = rows.get(input.id);
  if (!found) throw fail('not_found', `row ${input.id} was not found`);
  for (const [index, guard] of (input.require ?? []).entries()) {
    const column = meta.columns.get(guard.field);
    if (!column) throw fail('bad_input', `guard column ${guard.field} is not declared`);
    const have = found[guard.field];
    if (have === null || have === undefined || !holds(guard.op, compare(column.type, have, guard.value)))
      throw Object.assign(fail('precondition_failed', `guard ${index} did not hold`), {
        details: { index, field: guard.field },
      });
  }
  const next = { ...found, ...set, version: found.version + 1 };
  for (const [name, delta] of Object.entries(add)) {
    const column = meta.columns.get(name);
    const current = found[name];
    if (current === null || current === undefined)
      throw fail('bad_input', `column ${name} is null and cannot be adjusted`);
    if (column.type === 'integer') {
      if (typeof delta !== 'number') throw fail('bad_input', `column ${name} takes an integer delta`);
      if (!Number.isSafeInteger(current + delta)) throw fail('bad_input', `adjusting ${name} leaves the allowed range`);
      next[name] = current + delta;
    } else {
      const sum = BigInt(current) + BigInt(delta);
      if (sum < 0n || sum > MAX_MINOR) throw fail('bad_input', `adjusting ${name} leaves the allowed range`);
      next[name] = sum.toString();
    }
  }
  rows.set(found.id, next);
  return next;
}

export default { async activate() {}, async dispose() {} };

export const handlers = {
  async ping({ connection } = {}) {
    checkConnection(connection);
    return { ok: true, latency_ms: 0 };
  },
  async test_connection({ connection }) {
    checkConnection(connection);
    return {
      ok: true,
      ready_for_migration: true,
      checks: [{ id: 'reachable', ok: true, message: 'the in-memory reference answers', code: null }],
      facts: {
        server_version: null,
        server_major: null,
        pooled_detected: null,
        tls_encrypted: null,
        tls_verified: null,
        tls_error_code: null,
        extensions: [],
        target_empty: true,
        runtime_role: null,
      },
    };
  },
  async query(input) {
    checkConnection(input.connection);
    return answerQuery(input);
  },
  async begin({ connection } = {}) {
    checkConnection(connection);
    txCounter += 1;
    const tx = `tx-${txCounter}`;
    transactions.add(tx);
    return { tx };
  },
  async tx_query(input) {
    if (!transactions.has(input.tx)) throw fail('not_found', 'the transaction is not open');
    return answerQuery(input);
  },
  async commit({ tx }) {
    if (!transactions.delete(tx)) throw fail('not_found', 'the transaction is not open');
    return { committed: true };
  },
  async rollback({ tx }) {
    return { rolled_back: transactions.delete(tx) };
  },
  async migrate({ connection, plugin, tables: declared }) {
    checkConnection(connection);
    if (!Array.isArray(declared)) throw fail('bad_input', 'tables must be a list');
    let applied = 0;
    for (const table of declared) {
      const key = `${plugin}.${table.name}`;
      if (tables.has(key)) continue;
      tables.set(key, {
        columns: new Map(
          (table.columns ?? []).map((column) => [
            column.name,
            { type: column.type, nullable: column.nullable === true },
          ]),
        ),
        unique: (table.unique ?? []).map((set) => [...set]),
      });
      applied += 1;
    }
    return { applied };
  },
  async execute({ connection, scope, plugin, operation, input }) {
    checkConnection(connection);
    if (operation === 'batch') {
      for (const [index, pre] of (input.preconditions ?? []).entries()) {
        if (pre.kind !== 'row_absent') throw fail('bad_input', `precondition kind ${pre.kind} is not supported`);
        const meta = tables.get(`${plugin}.${pre.table}`);
        if (!meta) throw fail('bad_input', `table ${pre.table} was not migrated`);
        const set = meta.unique.find(
          (candidate) =>
            candidate.length === Object.keys(pre.key).length && candidate.every((column) => column in pre.key),
        );
        if (!set) throw fail('bad_input', 'key is not a declared unique key');
        const rows = rowsOf(scope, plugin, pre.table);
        for (const row of rows.values()) {
          if (set.every((column) => row[column] === pre.key[column]))
            throw Object.assign(fail('precondition_failed', `precondition ${index} did not hold`), {
              details: { index },
            });
        }
      }
      const results = [];
      for (const op of input.operations ?? []) {
        if (op.op !== 'insert') throw fail('bad_input', `batch op ${op.op} is not supported by this reference plugin`);
        const meta = tables.get(`${plugin}.${op.table}`);
        if (!meta) throw fail('bad_input', `table ${op.table} was not migrated`);
        const rows = rowsOf(scope, plugin, op.table);
        counter += 1;
        const row = { ...op.row, id: `r${counter}`, version: 1 };
        rows.set(row.id, row);
        results.push(row);
      }
      return { result: { results } };
    }
    const meta = tables.get(`${plugin}.${input.table}`);
    if (!meta) throw fail('bad_input', `table ${input.table} was not migrated`);
    const rows = rowsOf(scope, plugin, input.table);
    if (operation === 'insert') {
      counter += 1;
      const row = { ...input.row, id: `r${counter}`, version: 1 };
      rows.set(row.id, row);
      return { result: row };
    }
    if (operation === 'get') {
      if (!rows.has(input.id)) throw fail('not_found', `row ${input.id} was not found`);
      return { result: rows.get(input.id) };
    }
    if (operation === 'adjust') return { result: adjust(meta, rows, input) };
    throw fail('bad_input', `operation ${operation} is not supported by this reference plugin`);
  },
  async close() {
    const closed = transactions.size;
    transactions.clear();
    return { closed };
  },
};
