// The SQLite backend of the plugin data API. Plugins never send SQL: each statement is built here from declared names that
// passed an identifier check, every value is a parameter, and the scope predicate and the host-written scope columns are on
// every statement. Reads go straight to the store; each write, and each batch as a whole, runs in one transaction.
import crypto from 'node:crypto';
import AjvModule from 'ajv/dist/2020.js';
import dataApiSchema from '#contracts/schemas/data-api.schema.json' with { type: 'json' };
import { DataError, OPERATIONS } from '#contracts/src/data-api/reference-store.mjs';
import { physicalTable } from '../loader/tables.mjs';
import { scopeKeyOf } from '../rbac/policy.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { assertDataBackend } from './backend.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
ajv.addSchema(structuredClone(dataApiSchema));
const validators = Object.fromEntries(OPERATIONS.map((op) => [op, ajv.getSchema(`urn:data-api:0#/$defs/${op}_input`)]));

const RESERVED = ['id', 'tenant_id', 'store_id', 'version', 'created_at', 'updated_at'];
const HOST_OUT = ['id', 'version', 'created_at', 'updated_at'];
const IDENT = /^[a-z][a-z0-9_]{0,60}$/;
const MAX_MINOR = 9223372036854775807n;
const ISO = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/;
const COMPARE = { gt: '>', gte: '>=', lt: '<', lte: '<=' };
const ADDABLE = new Set(['integer', 'bigint_string', 'money']);
const WIDE = (type) => type === 'bigint_string' || type === 'money';
const DECIMAL_DELTA = /^-?(0|[1-9][0-9]{0,18})$/;
/** @param {string} type @param {unknown} value */
const goodDelta = (type, value) =>
  type === 'integer'
    ? Number.isSafeInteger(value)
    : Number.isSafeInteger(value) || (typeof value === 'string' && DECIMAL_DELTA.test(value));
/** @param {string} message @param {unknown} [details] */
const bad = (message, details = null) => new DataError('bad_input', message, details);

function isJson(value, depth = 0) {
  if (depth > 20) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.values(value).every((item) => isJson(item, depth + 1));
  return false;
}
function isIso(value) {
  const match = typeof value === 'string' ? ISO.exec(value) : null;
  if (match === null) return false;
  const date = new Date(`${match[1]}Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === match[1];
}
const canonicalTime = (value) => {
  const match = ISO.exec(value);
  if (match === null) throw bad(`timestamp is not valid`, { reason: 'bad_value' });
  return `${match[1]}.${(match[2] ?? '').padEnd(6, '0')}Z`;
};
const VALUE_CHECKS = {
  text: (v) => typeof v === 'string' && v.length <= 100000,
  integer: (v) => Number.isSafeInteger(v),
  bigint_string: (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v) && BigInt(v) <= MAX_MINOR,
  money: (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v) && BigInt(v) <= MAX_MINOR,
  boolean: (v) => typeof v === 'boolean',
  timestamp_iso: isIso,
  json: (v) => isJson(v) && JSON.stringify(v).length <= 65536,
};
function checkValue(name, type, nullable, value) {
  if (value === null) {
    if (!nullable) throw bad(`column "${name}" is not nullable`, { reason: 'not_nullable', column: name });
    return;
  }
  if (!VALUE_CHECKS[type](value))
    throw bad(`column "${name}" must be a valid ${type}`, { reason: 'bad_value', column: name, type });
}
function checkCondition(column, type, condition) {
  if (condition === null || typeof condition !== 'object') return checkValue(column, type, true, condition);
  for (const [op, operand] of Object.entries(condition)) {
    if (op === 'in') for (const item of operand) checkValue(column, type, true, item);
    else checkValue(column, type, op === 'eq' || op === 'ne', operand);
  }
  return undefined;
}

/** The SQL parameter for a value of a column type. Wide numbers go in as 64-bit integers, flags as 0 or 1. */
function toParam(type, value) {
  if (value === null || value === undefined) return null;
  if (type === 'boolean') return value ? 1 : 0;
  if (WIDE(type)) return BigInt(value);
  if (type === 'json') return JSON.stringify(value);
  if (type === 'timestamp_iso') return canonicalTime(value);
  return value;
}
const norm = (type, value) =>
  value === null || value === undefined
    ? null
    : type === 'timestamp_iso'
      ? canonicalTime(value)
      : structuredClone(value);
function fromSql(type, value) {
  if (value === null || value === undefined) return null;
  if (type === 'boolean') return Number(value) === 1;
  if (type === 'json') return JSON.parse(value);
  if (WIDE(type)) return String(value);
  if (type === 'integer') return Number(value);
  return value;
}

function buildMeta(plugin, table) {
  const physical = physicalTable(plugin, table.name);
  const names = [
    table.name,
    ...table.columns.map((c) => c.name),
    ...(table.unique ?? []).flat(),
    ...(table.indexes ?? []).flatMap((index) => index.columns),
  ];
  if (!/^p_[a-z0-9_]+__[a-z][a-z0-9_]*$/.test(physical) || !names.every((name) => IDENT.test(name))) {
    throw new TypeError(`plugin ${plugin}: a table, column or index name cannot be used by the data backend`);
  }
  const columns = new Map(
    table.columns.map((c) => [
      c.name,
      {
        type: c.type,
        nullable: c.nullable === true,
        ...(c.type === 'integer' && Number.isSafeInteger(c.min) ? { min: c.min } : {}),
      },
    ]),
  );
  const queryable = new Set(['id']);
  const uniques = (table.unique ?? []).map((set) => [...set]);
  for (const set of uniques) for (const column of set) queryable.add(column);
  for (const index of table.indexes ?? []) for (const column of index.columns) queryable.add(column);
  const select = [
    't.id',
    't.version',
    't.created_at',
    't.updated_at',
    ...[...columns].map(([name, c]) => (WIDE(c.type) ? `CAST(t.${name} AS TEXT) AS ${name}` : `t.${name}`)),
  ].join(', ');
  return { name: table.name, physical, columns, uniques, queryable, select };
}

function scopeOf(scope) {
  const part = (value) => value === null || (typeof value === 'string' && value !== '');
  if (
    scope === null ||
    typeof scope !== 'object' ||
    !part(scope.tenant) ||
    !part(scope.store) ||
    (scope.store !== null && scope.tenant === null)
  ) {
    throw new DataError('internal_error', 'the host must supply a tenant and a store scope', null);
  }
  return { key: scopeKeyOf(scope.tenant, scope.store), tenant: scope.tenant, store: scope.store };
}

const encodeCursor = (sig, value, id) =>
  Buffer.from(JSON.stringify({ s: sig, v: value ?? null, i: id })).toString('base64url');
function decodeCursor(cursor, sig) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new DataError('bad_cursor', 'the cursor is not valid', null);
  }
  if (!parsed || parsed.s !== sig || typeof parsed.i !== 'string')
    throw new DataError('bad_cursor', 'the cursor does not belong to this query', null);
  return parsed;
}

function conditionSql(column, type, condition, params) {
  const push = (value) => params.push(toParam(type, value));
  if (condition === null || typeof condition !== 'object') {
    push(condition);
    return `${column} IS ?`;
  }
  const parts = [];
  for (const [op, operand] of Object.entries(condition)) {
    if (op === 'eq' || op === 'ne') {
      push(operand);
      parts.push(`${column} IS${op === 'ne' ? ' NOT' : ''} ?`);
    } else if (op === 'in') {
      const real = operand.filter((item) => item !== null);
      const bits = [];
      if (real.length > 0) {
        for (const item of real) push(item);
        bits.push(`${column} IN (${real.map(() => '?').join(', ')})`);
      }
      if (real.length !== operand.length) bits.push(`${column} IS NULL`);
      parts.push(bits.length > 0 ? `(${bits.join(' OR ')})` : '0 = 1');
    } else if (COMPARE[op] !== undefined) {
      push(operand);
      parts.push(`${column} ${COMPARE[op]} ?`);
    } else {
      throw bad(`the filter operator "${op}" does not exist`, { reason: 'bad_operator' });
    }
  }
  return parts.length > 0 ? parts.join(' AND ') : '1 = 1';
}
// Null sorts as the largest value, ties break by id, and the direction applies to both.
const orderSql = (column, dir) =>
  dir === 'desc'
    ? `(${column} IS NULL) DESC, ${column} DESC, t.id DESC`
    : `(${column} IS NULL) ASC, ${column} ASC, t.id ASC`;
function afterSql(column, type, dir, marker, params) {
  const value = toParam(type, marker.v);
  if (dir !== 'desc') {
    if (value === null) {
      params.push(marker.i);
      return `(${column} IS NULL AND t.id > ?)`;
    }
    params.push(value, value, marker.i);
    return `(${column} > ? OR ${column} IS NULL OR (${column} = ? AND t.id > ?))`;
  }
  if (value === null) {
    params.push(marker.i);
    return `(${column} IS NOT NULL OR (${column} IS NULL AND t.id < ?))`;
  }
  params.push(value, value, marker.i);
  return `(${column} < ? OR (${column} = ? AND t.id < ?))`;
}

const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));

export function createSqliteDataBackend({ store, clock = () => new Date() }) {
  const declared = new Map();

  async function declare(plugin, tables) {
    const metas = new Map();
    for (const table of tables) {
      const meta = buildMeta(plugin, table);
      const found = await store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [
        meta.physical,
      ]);
      if (found === null)
        throw new TypeError(
          `the table ${meta.physical} of plugin ${plugin} does not exist; the loader creates it before the plugin starts`,
        );
      metas.set(table.name, meta);
    }
    declared.set(plugin, metas);
  }

  const metaFor = (plugin, name) => {
    const meta = declared.get(plugin)?.get(name);
    if (meta === undefined)
      throw bad(`table "${name}" is not declared by this plugin`, { reason: 'unknown_table', table: name });
    return meta;
  };
  const notFound = (table, id) =>
    new DataError('not_found', `row ${id} was not found in table ${table}`, { table, id });
  const decode = (meta, raw) => {
    const row = { id: raw.id, version: Number(raw.version), created_at: raw.created_at, updated_at: raw.updated_at };
    for (const [name, column] of meta.columns) row[name] = fromSql(column.type, raw[name]);
    return row;
  };
  const view = (row, fields) => {
    if (!fields) return structuredClone(row);
    const picked = {};
    for (const name of ['id', ...fields]) picked[name] = structuredClone(row[name]);
    return picked;
  };

  function checkRow(meta, row, partial) {
    for (const [name, value] of Object.entries(row)) {
      if (RESERVED.includes(name))
        throw bad(`column "${name}" is reserved because the host sets it`, { reason: 'reserved_column', column: name });
      const column = meta.columns.get(name);
      if (column === undefined)
        throw bad(`column "${name}" is not declared in table "${meta.name}"`, {
          reason: 'unknown_column',
          column: name,
        });
      checkValue(name, column.type, column.nullable, value);
      if (
        column.type === 'integer' &&
        Number.isSafeInteger(column.min) &&
        value !== null &&
        Number.isSafeInteger(value) &&
        value < column.min
      )
        throw bad(`column "${name}" is below its minimum`, { reason: 'out_of_range', column: name });
    }
    if (!partial) {
      for (const [name, column] of meta.columns) {
        if (!(name in row) && !column.nullable)
          throw bad(`column "${name}" is required`, { reason: 'missing_column', column: name });
      }
    }
  }
  function checkFields(meta, fields) {
    for (const name of fields ?? []) {
      if (!meta.columns.has(name) && !HOST_OUT.includes(name))
        throw bad(`field "${name}" is not declared in table "${meta.name}"`, {
          reason: 'unknown_column',
          column: name,
        });
    }
  }
  const fillRow = (meta, row) =>
    Object.fromEntries([...meta.columns].map(([name, column]) => [name, norm(column.type, row[name])]));

  async function fetchRow(db, ctx, meta, id) {
    const raw = await db.get(`SELECT ${meta.select} FROM ${meta.physical} AS t WHERE t.scope_key = ? AND t.id = ?`, [
      ctx.scope.key,
      id,
    ]);
    return raw === null ? null : decode(meta, raw);
  }
  async function findByKey(db, ctx, meta, set, values, excludeId) {
    const where = ['t.scope_key = ?', ...set.map((c) => `t.${c} IS ?`)];
    const params = [ctx.scope.key, ...set.map((c) => toParam(meta.columns.get(c).type, values[c]))];
    if (excludeId !== null) {
      where.push('t.id <> ?');
      params.push(excludeId);
    }
    const raw = await db.get(
      `SELECT ${meta.select} FROM ${meta.physical} AS t WHERE ${where.join(' AND ')} LIMIT 1`,
      params,
    );
    return raw === null ? null : decode(meta, raw);
  }
  async function assertNoConflict(db, ctx, meta, row, excludeId) {
    for (const set of meta.uniques) {
      if (set.some((c) => row[c] === null || row[c] === undefined)) continue;
      if ((await findByKey(db, ctx, meta, set, row, excludeId)) !== null)
        throw new DataError('conflict', 'a row with the same key already exists', { table: meta.name, key: set });
    }
  }

  async function doInsert(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkRow(meta, input.row, false);
    const filled = fillRow(meta, input.row);
    await assertNoConflict(db, ctx, meta, filled, null);
    const stamp = nowIso(clock());
    const names = [...meta.columns.keys()];
    const stored = { id: newId(), version: 1, created_at: stamp, updated_at: stamp, ...filled };
    await db.run(
      `INSERT INTO ${meta.physical} (id, scope_key, tenant_id, store_id, version, created_at, updated_at${names.map((n) => `, ${n}`).join('')}) VALUES (?, ?, ?, ?, ?, ?, ?${names.map(() => ', ?').join('')})`,
      [
        stored.id,
        ctx.scope.key,
        ctx.scope.tenant,
        ctx.scope.store,
        1,
        stamp,
        stamp,
        ...names.map((n) => toParam(meta.columns.get(n).type, filled[n])),
      ],
    );
    return stored;
  }
  async function doInsertIfAbsent(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const set = meta.uniques.find((candidate) => sameSet(candidate, input.key));
    if (set === undefined)
      throw bad('key is not a declared unique key', { reason: 'not_a_unique_key', key: input.key });
    checkRow(meta, input.row, false);
    for (const column of set) {
      if (input.row[column] === undefined || input.row[column] === null)
        throw bad(`key column "${column}" must have a value`, { reason: 'missing_key_value', column });
    }
    const existing = await findByKey(db, ctx, meta, set, fillRow(meta, input.row), null);
    if (existing !== null) return { inserted: false, row: view(existing) };
    return { inserted: true, row: view(await doInsert(db, ctx, input)) };
  }
  async function doUpdate(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkRow(meta, input.patch, true);
    const found = await fetchRow(db, ctx, meta, input.id);
    if (found === null) throw notFound(meta.name, input.id);
    if (found.version !== input.expected_version) {
      throw new DataError('version_conflict', 'expected_version does not match the stored version', {
        table: meta.name,
        id: input.id,
        expected: input.expected_version,
        actual: found.version,
      });
    }
    const patch = Object.fromEntries(
      Object.entries(input.patch).map(([name, value]) => [name, norm(meta.columns.get(name).type, value)]),
    );
    const next = { ...found, ...patch, version: found.version + 1, updated_at: nowIso(clock()) };
    await assertNoConflict(db, ctx, meta, next, found.id);
    const names = Object.keys(patch);
    await db.run(
      `UPDATE ${meta.physical} SET version = ?, updated_at = ?${names.map((n) => `, ${n} = ?`).join('')} WHERE scope_key = ? AND id = ?`,
      [
        next.version,
        next.updated_at,
        ...names.map((n) => toParam(meta.columns.get(n).type, patch[n])),
        ctx.scope.key,
        found.id,
      ],
    );
    return next;
  }
  async function doDelete(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const found = await fetchRow(db, ctx, meta, input.id);
    if (found === null) throw notFound(meta.name, input.id);
    if (input.expected_version !== undefined && found.version !== input.expected_version) {
      throw new DataError('version_conflict', 'expected_version does not match the stored version', {
        table: meta.name,
        id: input.id,
        expected: input.expected_version,
        actual: found.version,
      });
    }
    await db.run(`DELETE FROM ${meta.physical} WHERE scope_key = ? AND id = ?`, [ctx.scope.key, found.id]);
    return { deleted: true };
  }
  function guardSql(column, type, op, value, params) {
    params.push(toParam(type, value));
    if (op === 'eq') return `${column} IS ?`;
    if (op === 'ne') return `${column} IS NOT ?`;
    return `${column} ${COMPARE[op]} ?`;
  }
  function guardHolds(type, stored, op, value) {
    if (op === 'eq') return Object.is(stored, norm(type, value)) || (stored === null && value === null);
    if (op === 'ne') return !(Object.is(stored, norm(type, value)) || (stored === null && value === null));
    if (stored === null || value === null) return false;
    if (WIDE(type)) {
      const left = BigInt(stored);
      const right = BigInt(value);
      if (op === 'gt') return left > right;
      if (op === 'gte') return left >= right;
      if (op === 'lt') return left < right;
      return left <= right;
    }
    if (type === 'timestamp_iso') {
      const left = Date.parse(stored);
      const right = Date.parse(canonicalTime(value));
      if (op === 'gt') return left > right;
      if (op === 'gte') return left >= right;
      if (op === 'lt') return left < right;
      return left <= right;
    }
    if (op === 'gt') return stored > value;
    if (op === 'gte') return stored >= value;
    if (op === 'lt') return stored < value;
    return stored <= value;
  }
  async function doAdjust(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const add = input.add ?? {};
    const set = input.set ?? {};
    for (const name of Object.keys(add)) {
      const column = meta.columns.get(name);
      if (!column)
        throw bad(`column "${name}" is not declared in table "${meta.name}"`, {
          reason: 'unknown_column',
          column: name,
        });
      if (!ADDABLE.has(column.type))
        throw bad(`column "${name}" cannot be added to`, { reason: 'not_numeric', column: name });
      if (name in set) throw bad(`column "${name}" is in both add and set`, { reason: 'add_and_set', column: name });
      if (!goodDelta(column.type, add[name]))
        throw bad(`column "${name}" takes an integer delta`, { reason: 'bad_delta', column: name });
    }
    checkRow(meta, set, true);
    const guards = input.require ?? [];
    for (const guard of guards) {
      const column = meta.columns.get(guard.field);
      if (!column || column.type === 'json')
        throw bad(`guard column "${guard.field}" is not comparable`, {
          reason: 'unknown_column',
          column: guard.field,
        });
      checkValue(guard.field, column.type, guard.op === 'eq' || guard.op === 'ne', guard.value);
    }
    const stamp = nowIso(clock());
    const params = [];
    const sets = ['version = version + 1', 'updated_at = ?'];
    params.push(stamp);
    for (const [name, delta] of Object.entries(add)) {
      const type = meta.columns.get(name).type;
      params.push(WIDE(type) ? BigInt(delta) : delta);
      sets.push(`${name} = ${name} + ?`);
    }
    const patch = Object.fromEntries(
      Object.entries(set).map(([name, value]) => [name, norm(meta.columns.get(name).type, value)]),
    );
    for (const [name, value] of Object.entries(patch)) {
      params.push(toParam(meta.columns.get(name).type, value));
      sets.push(`${name} = ?`);
    }
    const where = ['scope_key = ?', 'id = ?'];
    params.push(ctx.scope.key, input.id);
    for (const name of Object.keys(add)) where.push(`${name} IS NOT NULL`);
    for (const [name, delta] of Object.entries(add)) {
      const column = meta.columns.get(name);
      const type = column.type;
      if (type === 'integer') {
        params.push(delta);
        where.push(`(${name} + ?) BETWEEN -9007199254740991 AND 9007199254740991`);
        if (Number.isSafeInteger(column.min)) {
          params.push(delta);
          where.push(`(${name} + ?) >= ${column.min}`);
        }
      } else {
        params.push(BigInt(delta), MAX_MINOR);
        where.push(`(${name} + ?) BETWEEN 0 AND ?`);
      }
    }
    for (const guard of guards)
      where.push(guardSql(guard.field, meta.columns.get(guard.field).type, guard.op, guard.value, params));
    const result = await db.run(`UPDATE ${meta.physical} SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`, params);
    if ((result?.changes ?? 0) > 0) {
      const stored = await fetchRow(db, ctx, meta, input.id);
      if (stored === null) throw notFound(meta.name, input.id);
      return stored;
    }
    const found = await fetchRow(db, ctx, meta, input.id);
    if (found === null) throw notFound(meta.name, input.id);
    for (const [index, guard] of guards.entries()) {
      const type = meta.columns.get(guard.field).type;
      if (!guardHolds(type, found[guard.field], guard.op, guard.value))
        throw new DataError('precondition_failed', `guard ${index} on "${guard.field}" did not hold`, {
          index,
          field: guard.field,
          table: meta.name,
          id: found.id,
        });
    }
    for (const name of Object.keys(add)) {
      if (found[name] === null)
        throw bad(`column "${name}" is null and cannot be adjusted`, { reason: 'null_column', column: name });
      const column = meta.columns.get(name);
      const type = column.type;
      try {
        if (type === 'integer') {
          const next = found[name] + add[name];
          if (Number.isSafeInteger(column.min) && next < column.min)
            throw new DataError('precondition_failed', `adjusting "${name}" would go below its minimum`, {
              reason: 'below_min',
              field: name,
              table: meta.name,
              id: found.id,
            });
          if (!Number.isSafeInteger(next))
            throw bad(`adjusting "${name}" leaves the allowed range`, { reason: 'out_of_range', column: name });
        } else {
          const next = BigInt(found[name]) + BigInt(add[name]);
          if (next < 0n || next > MAX_MINOR)
            throw bad(`adjusting "${name}" leaves the allowed range`, { reason: 'out_of_range', column: name });
        }
      } catch (error) {
        if (error instanceof DataError) throw error;
        throw bad(`adjusting "${name}" leaves the allowed range`, { reason: 'out_of_range', column: name });
      }
    }
    throw new DataError('conflict', 'the row changed at the same time; try again', {
      table: meta.name,
      id: input.id,
      retryable: true,
    });
  }
  async function doGet(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkFields(meta, input.fields);
    const found = await fetchRow(db, ctx, meta, input.id);
    if (found === null) throw notFound(meta.name, input.id);
    return view(found, input.fields);
  }
  async function doList(db, ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkFields(meta, input.fields);
    const typeOf = (column) => (column === 'id' ? 'text' : meta.columns.get(column).type);
    const known = (column) => column === 'id' || meta.columns.has(column);
    const where = input.where ?? {};
    const params = [ctx.scope.key];
    const clauses = ['t.scope_key = ?'];
    for (const [column, condition] of Object.entries(where)) {
      if (!known(column))
        throw bad(`column "${column}" is not declared in table "${meta.name}"`, { reason: 'unknown_column', column });
      if (!meta.queryable.has(column))
        throw new DataError('filter_not_allowed', `column "${column}" has no declared index`, {
          table: meta.name,
          column,
        });
      if (typeOf(column) === 'json')
        throw bad(`column "${column}" holds json and cannot be filtered`, { reason: 'json_not_comparable', column });
      checkCondition(column, typeOf(column), condition);
      clauses.push(conditionSql(`t.${column}`, typeOf(column), condition, params));
    }
    const sort = input.order_by ?? { column: 'id', direction: 'asc' };
    if (!known(sort.column))
      throw bad(`column "${sort.column}" is not declared in table "${meta.name}"`, {
        reason: 'unknown_column',
        column: sort.column,
      });
    if (!meta.queryable.has(sort.column))
      throw new DataError('sort_not_allowed', `column "${sort.column}" has no declared index`, {
        table: meta.name,
        column: sort.column,
      });
    const sortType = typeOf(sort.column);
    if (sortType === 'json')
      throw bad(`column "${sort.column}" holds json and cannot be sorted`, {
        reason: 'json_not_comparable',
        column: sort.column,
      });
    const signature = crypto
      .createHash('sha256')
      .update(JSON.stringify([meta.name, where, input.order_by ?? null]))
      .digest('hex')
      .slice(0, 16);
    if (input.cursor !== undefined && input.cursor !== null) {
      const at = decodeCursor(input.cursor, signature);
      try {
        checkValue(sort.column, sortType, true, at.v);
      } catch {
        throw new DataError('bad_cursor', 'the cursor does not belong to this query', null);
      }
      clauses.push(afterSql(`t.${sort.column}`, sortType, sort.direction, at, params));
    }
    const limit = input.limit ?? 50;
    params.push(limit + 1);
    const rows = await db.all(
      `SELECT ${meta.select} FROM ${meta.physical} AS t WHERE ${clauses.join(' AND ')} ORDER BY ${orderSql(`t.${sort.column}`, sort.direction)} LIMIT ?`,
      params,
    );
    const page = rows.slice(0, limit).map((raw) => decode(meta, raw));
    const last = page[page.length - 1];
    return {
      items: page.map((row) => view(row, input.fields)),
      next_cursor: rows.length > limit ? encodeCursor(signature, last[sort.column], last.id) : null,
    };
  }

  async function checkPreconditions(db, ctx, list) {
    for (const [index, condition] of list.entries()) {
      const meta = metaFor(ctx.plugin, condition.table);
      let holds;
      if (condition.kind === 'row_exists') holds = (await fetchRow(db, ctx, meta, condition.id)) !== null;
      else if (condition.kind === 'version_is')
        holds = (await fetchRow(db, ctx, meta, condition.id))?.version === condition.version;
      else {
        const columns = Object.keys(condition.key);
        const set = meta.uniques.find((candidate) => sameSet(candidate, columns));
        if (set === undefined)
          throw bad('key is not a declared unique key', { reason: 'not_a_unique_key', key: columns });
        for (const column of columns) checkValue(column, meta.columns.get(column).type, false, condition.key[column]);
        holds =
          (await findByKey(
            db,
            ctx,
            meta,
            set,
            Object.fromEntries(columns.map((c) => [c, norm(meta.columns.get(c).type, condition.key[c])])),
            null,
          )) === null;
      }
      if (!holds)
        throw new DataError('precondition_failed', `precondition ${index} (${condition.kind}) did not hold`, {
          index,
          kind: condition.kind,
          table: condition.table,
        });
    }
  }
  async function applyOne(db, ctx, operation) {
    switch (operation.op) {
      case 'insert':
        return view(await doInsert(db, ctx, operation));
      case 'insert_if_absent':
        return doInsertIfAbsent(db, ctx, operation);
      case 'update':
        return view(await doUpdate(db, ctx, operation));
      case 'adjust':
        return view(await doAdjust(db, ctx, operation));
      default:
        return doDelete(db, ctx, operation);
    }
  }
  async function doBatch(db, ctx, input) {
    if (input.preconditions) await checkPreconditions(db, ctx, input.preconditions);
    const results = [];
    for (const [index, operation] of input.operations.entries()) {
      try {
        results.push(await applyOne(db, ctx, operation));
      } catch (error) {
        if (error instanceof DataError)
          throw new DataError(error.code, error.message, { ...(error.details ?? {}), batch_index: index });
        throw error;
      }
    }
    return { results };
  }
  async function write(db, ctx, op, input) {
    switch (op) {
      case 'insert':
        return view(await doInsert(db, ctx, input));
      case 'insert_if_absent':
        return doInsertIfAbsent(db, ctx, input);
      case 'update':
        return view(await doUpdate(db, ctx, input));
      case 'delete':
        return doDelete(db, ctx, input);
      case 'adjust':
        return view(await doAdjust(db, ctx, input));
      default:
        return doBatch(db, ctx, input);
    }
  }

  function mapError(error) {
    if (error instanceof DataError) return error;
    if (error?.code === 'store_unique')
      return new DataError('conflict', 'a row with the same key already exists', null);
    if (error?.code === 'store_busy') return new DataError('unavailable', 'the data store is busy; try again', null);
    return error;
  }

  async function execute(scope, plugin, op, input) {
    const where = scopeOf(scope);
    if (!OPERATIONS.includes(op)) throw new DataError('unknown_method', `data operation "${op}" does not exist`, null);
    const validate = validators[op];
    if (validate === undefined) throw new DataError('unknown_method', `data operation "${op}" does not exist`, null);
    if (!validate(input)) {
      const errors = (validate.errors ?? []).slice(0, 10).map((e) => `${e.instancePath || '(input)'}: ${e.message}`);
      throw bad('input does not match the data API shape', { reason: 'schema', errors });
    }
    const ctx = { plugin, scope: where };
    try {
      if (op === 'get') return await doGet(store, ctx, input);
      if (op === 'list') return await doList(store, ctx, input);
      return await store.transaction((tx) => write(tx, ctx, op, input));
    } catch (error) {
      throw mapError(error);
    }
  }

  async function rowCount(scope, plugin, table) {
    const meta = metaFor(plugin, table);
    const row = await store.get(`SELECT COUNT(*) AS n FROM ${meta.physical} WHERE scope_key = ?`, [scopeOf(scope).key]);
    return Number(row.n);
  }

  return assertDataBackend({
    name: 'sqlite',
    declare,
    execute,
    rowCount,
    close: async () => {
      declared.clear();
    },
  });
}
