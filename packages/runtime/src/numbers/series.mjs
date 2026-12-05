// Number series. Every call that changes a series runs inside the caller's transaction, so a rollback consumes nothing.
import { formatNumber } from '#contracts/src/numbers/reference-series.mjs';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped, TENANT_WIDE_STORE } from '../tenancy/scope.mjs';

export class NumberError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'NumberError';
    this.code = code;
    this.details = details;
  }
}

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PREFIX = /^[A-Za-z0-9._/-]{0,20}$/;

export const yearIn = (timeZone, date) =>
  Number(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric' }).format(date));

export function createNumbers({ store, timeZone = () => 'UTC', clock = () => new Date(), newId = defaultNewId }) {
  // A store-level series wins over a tenant-wide one of the same name.
  const find = (tx, where, name) =>
    tx.get(
      `SELECT id, prefix, include_year, pad_width, scope_level FROM number_series
       WHERE tenant_id = ? AND name = ? AND store_id IN (?, ?) ORDER BY CASE WHEN store_id = ? THEN 0 ELSE 1 END`,
      [where.tenant, name, where.store, TENANT_WIDE_STORE, where.store],
    );

  async function define(tx, scope, def) {
    const where = normalizeScope(scope);
    if (
      !NAME.test(def?.name ?? '') ||
      !PREFIX.test(def.prefix ?? '') ||
      !Number.isInteger(def.pad_width) ||
      def.pad_width < 1 ||
      def.pad_width > 12 ||
      !Number.isInteger(def.start) ||
      def.start < 1 ||
      !['store', 'tenant'].includes(def.scope_level ?? 'store')
    )
      throw new NumberError('bad_input', 'the series definition is not valid');
    const level = def.scope_level ?? 'store';
    const owner = level === 'tenant' ? TENANT_WIDE_STORE : where.store;
    const known = await tx.get('SELECT id FROM number_series WHERE tenant_id = ? AND store_id = ? AND name = ?', [
      where.tenant,
      owner,
      def.name,
    ]);
    if (known !== null) throw new NumberError('conflict', `number series ${def.name} already exists`);
    await tx.run(
      'INSERT INTO number_series (id, tenant_id, store_id, name, prefix, include_year, pad_width, start_value, next_value, scope_level, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        newId(),
        where.tenant,
        owner,
        def.name,
        def.prefix ?? '',
        def.include_year ? 1 : 0,
        def.pad_width,
        def.start,
        def.start,
        level,
        nowIso(clock()),
      ],
    );
    return { name: def.name };
  }

  async function allocate(tx, scope, { series, document_type: type, document_id: documentId }) {
    const where = normalizeScope(scope);
    const row = await find(tx, where, series);
    if (row === null) throw new NumberError('not_found', `number series ${series} does not exist`);
    // Take the series row lock first: later reads in this transaction see the settled counter and issued rows.
    await tx.run('UPDATE number_series SET next_value = next_value WHERE id = ?', [row.id]);
    const same = await tx.get(
      'SELECT seq, formatted, issued_at FROM number_issued WHERE series_id = ? AND document_type = ? AND document_id = ? AND voided_at IS NULL',
      [row.id, type, documentId],
    );
    if (same !== null)
      return {
        series,
        number: same.formatted,
        value: Number(same.seq),
        issued_at: same.issued_at,
        created: false,
      };
    const current = await tx.get('SELECT next_value FROM number_series WHERE id = ?', [row.id]);
    const seq = Number(current.next_value);
    const issuedAt = nowIso(clock());
    const formatted = formatNumber(
      { prefix: row.prefix, include_year: row.include_year === 1, pad_width: Number(row.pad_width) },
      yearIn(timeZone(), clock()),
      seq,
    );
    await tx.run('UPDATE number_series SET next_value = next_value + 1 WHERE id = ?', [row.id]);
    await tx.run(
      'INSERT INTO number_issued (id, tenant_id, store_id, series_id, seq, formatted, document_type, document_id, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [newId(), where.tenant, where.store, row.id, seq, formatted, type, documentId, issuedAt],
    );
    return { series, number: formatted, value: seq, issued_at: issuedAt, created: true };
  }

  async function voidNumber(tx, scope, { series, number, reason }) {
    const where = normalizeScope(scope);
    const row = await find(tx, where, series);
    if (row === null) throw new NumberError('not_found', `number series ${series} does not exist`);
    const at = nowIso(clock());
    const label = String(number);
    const done = await tx.run(
      'UPDATE number_issued SET voided_at = ?, void_reason = ? WHERE series_id = ? AND formatted = ? AND voided_at IS NULL',
      [at, String(reason ?? '').slice(0, 200), row.id, label],
    );
    if (done.changes === 1) return { voided: true, voided_at: at };
    const issued = await tx.get('SELECT voided_at FROM number_issued WHERE series_id = ? AND formatted = ?', [
      row.id,
      label,
    ]);
    if (issued === null) throw new NumberError('not_found', `number ${number} was not issued in ${series}`);
    throw new NumberError('conflict', `number ${number} of ${series} is already void`);
  }

  const transaction = (scope, fn) => runScoped(store, normalizeScope(scope), fn);
  return {
    define,
    allocate,
    void: voidNumber,
    issued: (tx, scope, series) =>
      find(tx, normalizeScope(scope), series).then((row) =>
        row === null
          ? []
          : tx.all(
              'SELECT seq, formatted, document_type, document_id, issued_at, voided_at FROM number_issued WHERE series_id = ? ORDER BY seq',
              [row.id],
            ),
      ),
    transaction,
    allocateStandalone: (scope, input) => transaction(scope, (tx) => allocate(tx, scope, input)),
    voidStandalone: (scope, input) => transaction(scope, (tx) => voidNumber(tx, scope, input)),
  };
}
