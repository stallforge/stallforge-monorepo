// In-memory reference of the plugin data API in specs/data-api.md.
// The host supplies the scope (tenant and store). A plugin can never pass one, and a plugin can only reach
// tables it declared in its manifest. There is no raw query and no open transaction.
import crypto from 'node:crypto';
import fs from 'node:fs';
import AjvModule from 'ajv/dist/2020.js';
import { uuidv7 } from '../ids.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
export const OPERATIONS = Object.freeze([
  'get',
  'list',
  'insert',
  'insert_if_absent',
  'update',
  'delete',
  'batch',
  'adjust',
]);
const RESERVED = ['id', 'tenant_id', 'store_id', 'version', 'created_at', 'updated_at'];
const OUTPUT_HOST_COLUMNS = ['id', 'version', 'created_at', 'updated_at'];
const MAX_MINOR = 9223372036854775807n;
const ADDABLE = new Set(['integer', 'bigint_string', 'money']);

const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
ajv.addSchema(JSON.parse(fs.readFileSync(new URL('../../schemas/data-api.schema.json', import.meta.url), 'utf8')));
const validators = Object.fromEntries(OPERATIONS.map((op) => [op, ajv.getSchema(`urn:data-api:0#/$defs/${op}_input`)]));

export class DataError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'DataError';
    this.code = code;
    this.details = details;
  }
}

const bad = (message, details = null) => new DataError('bad_input', message, details);

function isJson(value, depth = 0) {
  if (depth > 20) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value).every((item) => isJson(item, depth + 1));
  }
  return false;
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

const VALUE_CHECKS = {
  text: (v) => typeof v === 'string' && v.length <= 100000,
  integer: (v) => Number.isSafeInteger(v),
  bigint_string: (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v) && BigInt(v) <= MAX_MINOR,
  money: (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v) && BigInt(v) <= MAX_MINOR,
  boolean: (v) => typeof v === 'boolean',
  timestamp_iso: isIsoTimestamp,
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

const DECIMAL_DELTA = /^-?(0|[1-9][0-9]{0,18})$/;

function goodDelta(type, value) {
  if (type === 'integer') return Number.isSafeInteger(value);
  return Number.isSafeInteger(value) || (typeof value === 'string' && DECIMAL_DELTA.test(value));
}

function addDelta(name, type, current, delta) {
  if (!goodDelta(type, delta))
    throw bad(`column "${name}" takes an integer delta`, { reason: 'bad_delta', column: name });
  if (current === null || current === undefined)
    throw bad(`column "${name}" is null and cannot be adjusted`, { reason: 'null_column', column: name });
  const outOfRange = () =>
    bad(`adjusting "${name}" leaves the allowed range`, { reason: 'out_of_range', column: name });
  if (type === 'integer') {
    const next = current + delta;
    if (!Number.isSafeInteger(next)) throw outOfRange();
    return next;
  }
  const next = BigInt(current) + BigInt(delta);
  if (next < 0n || next > MAX_MINOR) throw outOfRange();
  return next.toString();
}

function compareValues(type, a, b) {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull && bNull ? 0 : aNull ? 1 : -1; // null sorts as the largest value
  if (type === 'bigint_string' || type === 'money') {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (type === 'boolean') return Number(a) - Number(b);
  if (type === 'integer') return a - b;
  if (type === 'timestamp_iso') return Date.parse(a) - Date.parse(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function equal(type, a, b) {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull && bNull;
  return compareValues(type, a, b) === 0;
}

function matches(type, value, condition) {
  if (condition === null || typeof condition !== 'object') return equal(type, value, condition);
  return Object.entries(condition).every(([op, operand]) => {
    if (op === 'eq') return equal(type, value, operand);
    if (op === 'ne') return !equal(type, value, operand);
    if (op === 'in') return operand.some((item) => equal(type, value, item));
    if (value === null || value === undefined) return false;
    const order = compareValues(type, value, operand);
    if (op === 'gt') return order > 0;
    if (op === 'gte') return order >= 0;
    if (op === 'lt') return order < 0;
    return order <= 0;
  });
}

function checkCondition(column, type, condition) {
  if (condition === null || typeof condition !== 'object') return checkValue(column, type, true, condition);
  for (const [op, operand] of Object.entries(condition)) {
    if (op === 'in') {
      for (const item of operand) checkValue(column, type, true, item);
    } else {
      checkValue(column, type, op === 'eq' || op === 'ne', operand);
    }
  }
  return undefined;
}

const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));
const uniqueValue = (set, row) => {
  const values = set.map((column) => row[column]);
  return values.some((v) => v === null || v === undefined) ? null : JSON.stringify(values);
};

function buildMeta(table) {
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
  const uniques = (table.unique ?? []).map((set) => [...set]);
  const queryable = new Set(['id']);
  for (const set of uniques) for (const column of set) queryable.add(column);
  for (const index of table.indexes ?? []) for (const column of index.columns) queryable.add(column);
  return { name: table.name, columns, uniques, queryable };
}

function checkScope(scope) {
  const good =
    scope && typeof scope.tenant === 'string' && scope.tenant && typeof scope.store === 'string' && scope.store;
  if (!good) throw new DataError('internal_error', 'the host must supply a tenant and a store scope', null);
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
  if (!parsed || parsed.s !== sig || typeof parsed.i !== 'string') {
    throw new DataError('bad_cursor', 'the cursor does not belong to this query', null);
  }
  return parsed;
}

export function createReferenceStore({ now = () => new Date(), newId = () => uuidv7() } = {}) {
  const declared = new Map(); // plugin -> Map(table -> meta)
  const tables = new Map(); // scope|plugin|table -> Map(id -> row)

  function metaFor(plugin, name) {
    const meta = declared.get(plugin)?.get(name);
    if (!meta) throw bad(`table "${name}" is not declared by this plugin`, { reason: 'unknown_table', table: name });
    return meta;
  }

  function rowsFor(scope, plugin, meta) {
    const key = [scope.tenant, scope.store, plugin, meta.name].join('\u0000');
    let map = tables.get(key);
    if (!map) {
      map = new Map();
      tables.set(key, map);
    }
    return map;
  }

  function checkRow(meta, row, partial) {
    for (const [name, value] of Object.entries(row)) {
      if (RESERVED.includes(name))
        throw bad(`column "${name}" is reserved because the host sets it`, { reason: 'reserved_column', column: name });
      const column = meta.columns.get(name);
      if (!column)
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

  const fillRow = (meta, row) =>
    Object.fromEntries([...meta.columns.keys()].map((name) => [name, structuredClone(row[name] ?? null)]));

  function findConflict(map, meta, candidate, excludeId) {
    for (const set of meta.uniques) {
      const wanted = uniqueValue(set, candidate);
      if (wanted === null) continue;
      for (const [id, row] of map) if (id !== excludeId && uniqueValue(set, row) === wanted) return set;
    }
    return null;
  }

  function view(row, fields) {
    if (!fields) return structuredClone(row);
    const picked = {};
    for (const name of ['id', ...fields]) picked[name] = row[name];
    return structuredClone(picked);
  }

  function checkFields(meta, fields) {
    for (const name of fields ?? []) {
      if (!meta.columns.has(name) && !OUTPUT_HOST_COLUMNS.includes(name)) {
        throw bad(`field "${name}" is not declared in table "${meta.name}"`, {
          reason: 'unknown_column',
          column: name,
        });
      }
    }
  }

  const notFound = (table, id) =>
    new DataError('not_found', `row ${id} was not found in table ${table}`, { table, id });

  function doInsert(ctx, journal, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkRow(meta, input.row, false);
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    const filled = fillRow(meta, input.row);
    const clash = findConflict(map, meta, filled, null);
    if (clash)
      throw new DataError('conflict', 'a row with the same key already exists', { table: meta.name, key: clash });
    const stamp = now().toISOString();
    const stored = { id: newId(), version: 1, created_at: stamp, updated_at: stamp, ...filled };
    map.set(stored.id, stored);
    journal.push(() => map.delete(stored.id));
    return stored;
  }

  function doInsertIfAbsent(ctx, journal, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const set = meta.uniques.find((candidate) => sameSet(candidate, input.key));
    if (!set) throw bad('key is not a declared unique key', { reason: 'not_a_unique_key', key: input.key });
    checkRow(meta, input.row, false);
    for (const column of set) {
      if (input.row[column] === undefined || input.row[column] === null) {
        throw bad(`key column "${column}" must have a value`, { reason: 'missing_key_value', column });
      }
    }
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    const wanted = uniqueValue(set, input.row);
    const existing = [...map.values()].find((row) => uniqueValue(set, row) === wanted);
    if (existing) return { inserted: false, row: view(existing) };
    return { inserted: true, row: view(doInsert(ctx, journal, input)) };
  }

  function doUpdate(ctx, journal, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkRow(meta, input.patch, true);
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    const found = map.get(input.id);
    if (!found) throw notFound(meta.name, input.id);
    if (found.version !== input.expected_version) {
      throw new DataError('version_conflict', 'expected_version does not match the stored version', {
        table: meta.name,
        id: input.id,
        expected: input.expected_version,
        actual: found.version,
      });
    }
    const next = {
      ...found,
      ...structuredClone(input.patch),
      version: found.version + 1,
      updated_at: now().toISOString(),
    };
    const clash = findConflict(map, meta, next, found.id);
    if (clash)
      throw new DataError('conflict', 'a row with the same key already exists', { table: meta.name, key: clash });
    map.set(found.id, next);
    journal.push(() => map.set(found.id, found));
    return next;
  }

  function doAdjust(ctx, journal, input) {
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
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    const found = map.get(input.id);
    if (!found) throw notFound(meta.name, input.id);
    guards.forEach((guard, index) => {
      const type = meta.columns.get(guard.field).type;
      if (!matches(type, found[guard.field], { [guard.op]: guard.value }))
        throw new DataError('precondition_failed', `guard ${index} on "${guard.field}" did not hold`, {
          index,
          field: guard.field,
          table: meta.name,
          id: found.id,
        });
    });
    const next = { ...found, ...structuredClone(set), version: found.version + 1, updated_at: now().toISOString() };
    for (const [name, delta] of Object.entries(add)) {
      const column = meta.columns.get(name);
      next[name] = addDelta(name, column.type, found[name], delta);
      if (column.type === 'integer' && Number.isSafeInteger(column.min) && next[name] < column.min)
        throw new DataError('precondition_failed', `adjusting "${name}" would go below its minimum`, {
          reason: 'below_min',
          field: name,
          table: meta.name,
          id: found.id,
        });
    }
    const clash = findConflict(map, meta, next, found.id);
    if (clash)
      throw new DataError('conflict', 'a row with the same key already exists', { table: meta.name, key: clash });
    map.set(found.id, next);
    journal.push(() => map.set(found.id, found));
    return next;
  }

  function doDelete(ctx, journal, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    const found = map.get(input.id);
    if (!found) throw notFound(meta.name, input.id);
    if (input.expected_version !== undefined && found.version !== input.expected_version) {
      throw new DataError('version_conflict', 'expected_version does not match the stored version', {
        table: meta.name,
        id: input.id,
        expected: input.expected_version,
        actual: found.version,
      });
    }
    map.delete(found.id);
    journal.push(() => map.set(found.id, found));
    return { deleted: true };
  }

  function doGet(ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    checkFields(meta, input.fields);
    const found = rowsFor(ctx.scope, ctx.plugin, meta).get(input.id);
    if (!found) throw notFound(meta.name, input.id);
    return view(found, input.fields);
  }

  function doList(ctx, input) {
    const meta = metaFor(ctx.plugin, input.table);
    const map = rowsFor(ctx.scope, ctx.plugin, meta);
    checkFields(meta, input.fields);
    const typeOf = (column) => (column === 'id' ? 'text' : meta.columns.get(column).type);
    const known = (column) => column === 'id' || meta.columns.has(column);
    const where = input.where ?? {};
    const conditions = Object.entries(where).map(([column, condition]) => {
      if (!known(column))
        throw bad(`column "${column}" is not declared in table "${meta.name}"`, { reason: 'unknown_column', column });
      if (!meta.queryable.has(column)) {
        throw new DataError('filter_not_allowed', `column "${column}" has no declared index`, {
          table: meta.name,
          column,
        });
      }
      checkCondition(column, typeOf(column), condition);
      return [column, typeOf(column), condition];
    });
    const sort = input.order_by ?? { column: 'id', direction: 'asc' };
    if (!known(sort.column))
      throw bad(`column "${sort.column}" is not declared in table "${meta.name}"`, {
        reason: 'unknown_column',
        column: sort.column,
      });
    if (!meta.queryable.has(sort.column)) {
      throw new DataError('sort_not_allowed', `column "${sort.column}" has no declared index`, {
        table: meta.name,
        column: sort.column,
      });
    }
    const sortType = typeOf(sort.column);
    const sign = sort.direction === 'desc' ? -1 : 1;
    const compare = (a, b) =>
      sign * (compareValues(sortType, a[sort.column], b[sort.column]) || compareValues('text', a.id, b.id));
    const signature = crypto
      .createHash('sha256')
      .update(JSON.stringify([meta.name, where, input.order_by ?? null]))
      .digest('hex')
      .slice(0, 16);
    let items = [...map.values()].filter((row) =>
      conditions.every(([column, type, condition]) => matches(type, row[column], condition)),
    );
    items.sort(compare);
    if (input.cursor !== undefined && input.cursor !== null) {
      const at = decodeCursor(input.cursor, signature);
      const marker = { id: at.i, [sort.column]: at.v };
      items = items.filter((row) => compare(row, marker) > 0);
    }
    const limit = input.limit ?? 50;
    const page = items.slice(0, limit);
    const last = page[page.length - 1];
    const next = items.length > limit ? encodeCursor(signature, last[sort.column], last.id) : null;
    return { items: page.map((row) => view(row, input.fields)), next_cursor: next };
  }

  function checkPreconditions(ctx, list) {
    list.forEach((condition, index) => {
      const meta = metaFor(ctx.plugin, condition.table);
      const map = rowsFor(ctx.scope, ctx.plugin, meta);
      let holds;
      if (condition.kind === 'row_exists') {
        holds = map.has(condition.id);
      } else if (condition.kind === 'version_is') {
        holds = map.get(condition.id)?.version === condition.version;
      } else {
        const columns = Object.keys(condition.key);
        if (!meta.uniques.some((set) => sameSet(set, columns))) {
          throw bad('key is not a declared unique key', { reason: 'not_a_unique_key', key: columns });
        }
        for (const column of columns) checkValue(column, meta.columns.get(column).type, false, condition.key[column]);
        holds = ![...map.values()].some((row) =>
          columns.every((column) => equal(meta.columns.get(column).type, row[column], condition.key[column])),
        );
      }
      if (!holds) {
        throw new DataError('precondition_failed', `precondition ${index} (${condition.kind}) did not hold`, {
          index,
          kind: condition.kind,
          table: condition.table,
        });
      }
    });
  }

  function applyOne(ctx, journal, operation) {
    switch (operation.op) {
      case 'insert':
        return view(doInsert(ctx, journal, operation));
      case 'insert_if_absent':
        return doInsertIfAbsent(ctx, journal, operation);
      case 'update':
        return view(doUpdate(ctx, journal, operation));
      case 'adjust':
        return view(doAdjust(ctx, journal, operation));
      default:
        return doDelete(ctx, journal, operation);
    }
  }

  function doBatch(ctx, input) {
    if (input.preconditions) checkPreconditions(ctx, input.preconditions);
    const journal = [];
    const results = [];
    try {
      input.operations.forEach((operation, index) => {
        try {
          results.push(applyOne(ctx, journal, operation));
        } catch (error) {
          if (error instanceof DataError)
            throw new DataError(error.code, error.message, { ...(error.details ?? {}), batch_index: index });
          throw error;
        }
      });
    } catch (error) {
      for (let i = journal.length - 1; i >= 0; i -= 1) journal[i]();
      throw error;
    }
    return { results };
  }

  return {
    // Declares the tables a plugin put in its manifest. Declaring again replaces the declaration and keeps the data.
    declare(plugin, tableList) {
      declared.set(plugin, new Map(tableList.map((table) => [table.name, buildMeta(table)])));
    },
    execute(scope, plugin, op, input) {
      checkScope(scope);
      if (!OPERATIONS.includes(op))
        throw new DataError('unknown_method', `data operation "${op}" does not exist`, null);
      const validate = validators[op];
      if (!validate(input)) {
        const errors = validate.errors.slice(0, 10).map((e) => `${e.instancePath || '(input)'}: ${e.message}`);
        throw bad('input does not match the data API shape', { reason: 'schema', errors });
      }
      const ctx = { scope, plugin };
      const journal = [];
      switch (op) {
        case 'get':
          return doGet(ctx, input);
        case 'list':
          return doList(ctx, input);
        case 'insert':
          return view(doInsert(ctx, journal, input));
        case 'insert_if_absent':
          return doInsertIfAbsent(ctx, journal, input);
        case 'update':
          return view(doUpdate(ctx, journal, input));
        case 'delete':
          return doDelete(ctx, journal, input);
        case 'adjust':
          return view(doAdjust(ctx, journal, input));
        default:
          return doBatch(ctx, input);
      }
    },
    rowCount(scope, plugin, table) {
      return rowsFor(scope, plugin, metaFor(plugin, table)).size;
    },
  };
}
