// In-memory reference of the number series contract in specs/numbers.md. A host reads the same rules; a rolled-back
// transaction consumes nothing, an issued number is never reused, and only a void changes an issued row.
import { DataError } from '../data-api/reference-store.mjs';

export const SERIES_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PREFIX = /^[A-Za-z0-9._/-]{0,20}$/;
const fail = (code, message, details = null) => new DataError(code, message, details);

export function formatNumber(series, year, value) {
  const prefix = series.prefix ?? '';
  const middle = series.include_year ? `${year}-` : '';
  return `${prefix}${middle}${String(value).padStart(series.pad_width, '0')}`;
}

const text = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max;

function checkScope(scope) {
  const good =
    scope && typeof scope.tenant === 'string' && scope.tenant && typeof scope.store === 'string' && scope.store;
  if (!good) throw fail('internal_error', 'the host must supply a tenant and a store scope');
}

function checkDefinition(def) {
  const good =
    def !== null &&
    typeof def === 'object' &&
    typeof def.name === 'string' &&
    SERIES_NAME.test(def.name) &&
    (def.prefix === undefined || (typeof def.prefix === 'string' && PREFIX.test(def.prefix))) &&
    typeof def.include_year === 'boolean' &&
    Number.isInteger(def.pad_width) &&
    def.pad_width >= 1 &&
    def.pad_width <= 12 &&
    Number.isInteger(def.start) &&
    def.start >= 1 &&
    (def.scope_level === 'store' || def.scope_level === 'tenant');
  if (!good) throw fail('bad_input', 'the series definition is not valid', { reason: 'bad_series' });
}

export function createReferenceNumbers({ now = () => new Date(), timeZone = 'UTC' } = {}) {
  let defs = new Map(); // key -> definition
  let counters = new Map(); // key -> next value
  let issued = new Map(); // key -> rows
  const year = () => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric' }).format(now());
  const storeKey = (scope, name) => `${scope.tenant}\u0000${scope.store}\u0000${name}`;
  const tenantKey = (scope, name) => `${scope.tenant}\u0000*\u0000${name}`;
  const keyFor = (scope, name) => [storeKey(scope, name), tenantKey(scope, name)].find((key) => defs.has(key));

  const snapshot = () => ({
    defs: new Map([...defs].map(([key, value]) => [key, structuredClone(value)])),
    counters: new Map(counters),
    issued: new Map([...issued].map(([key, rows]) => [key, structuredClone(rows)])),
  });
  const restore = (saved) => {
    defs = saved.defs;
    counters = saved.counters;
    issued = saved.issued;
  };

  const api = {
    define(scope, def) {
      checkScope(scope);
      checkDefinition(def);
      const key = def.scope_level === 'tenant' ? tenantKey(scope, def.name) : storeKey(scope, def.name);
      if (defs.has(key)) throw fail('conflict', `series ${def.name} already exists`, { series: def.name });
      defs.set(key, structuredClone(def));
      issued.set(key, []);
    },
    allocate(scope, input) {
      checkScope(scope);
      if (!text(input?.document_type, 100) || !text(input?.document_id, 200))
        throw fail('bad_input', 'document_type and document_id must be non-empty text', { reason: 'bad_document' });
      const key = typeof input.series === 'string' ? keyFor(scope, input.series) : undefined;
      if (!key) throw fail('not_found', `series ${String(input.series)} does not exist`, { series: input.series });
      const rows = issued.get(key);
      const same = rows.find(
        (row) =>
          row.document_type === input.document_type && row.document_id === input.document_id && row.voided_at === null,
      );
      if (same)
        return {
          series: input.series,
          number: same.number,
          value: same.value,
          issued_at: same.issued_at,
          created: false,
        };
      const def = defs.get(key);
      const value = counters.get(key) ?? def.start;
      counters.set(key, value + 1);
      const row = {
        series: input.series,
        number: formatNumber(def, year(), value),
        value,
        document_type: input.document_type,
        document_id: input.document_id,
        issued_at: now().toISOString(),
        voided_at: null,
        void_reason: null,
      };
      rows.push(row);
      return { series: row.series, number: row.number, value, issued_at: row.issued_at, created: true };
    },
    void(scope, input) {
      checkScope(scope);
      if (!text(input?.reason, 500) || !text(input?.number, 100))
        throw fail('bad_input', 'number and reason must be non-empty text', { reason: 'bad_void' });
      const key = typeof input.series === 'string' ? keyFor(scope, input.series) : undefined;
      if (!key) throw fail('not_found', `series ${String(input.series)} does not exist`, { series: input.series });
      const row = issued.get(key).find((item) => item.number === input.number);
      if (!row) throw fail('not_found', `number ${input.number} was not issued`, { series: input.series });
      if (row.voided_at !== null)
        throw fail('conflict', `number ${input.number} is already void`, { series: input.series });
      row.voided_at = now().toISOString();
      row.void_reason = input.reason;
      return { voided: true, voided_at: row.voided_at };
    },
    issued(scope, series) {
      checkScope(scope);
      const key = keyFor(scope, series);
      return key ? structuredClone(issued.get(key)) : [];
    },
    // Runs fn with this object. When fn throws (or its promise rejects) every counter, row and definition is put
    // back as it was, so nothing is consumed.
    transaction(fn) {
      const saved = snapshot();
      try {
        const result = fn(api);
        if (typeof result?.then === 'function')
          return result.catch((error) => {
            restore(saved);
            throw error;
          });
        return result;
      } catch (error) {
        restore(saved);
        throw error;
      }
    },
  };
  return api;
}
