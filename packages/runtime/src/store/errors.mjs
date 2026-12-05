// Errors raised by the store, the migration runner and the boot record. Each code maps to a code from the closed
// API error list, so the HTTP layer can answer without guessing.
export const STORE_ERROR_API_CODES = Object.freeze({
  store_busy: 'unavailable',
  store_unavailable: 'unavailable',
  store_generation_stale: 'conflict',
  store_closed: 'internal_error',
  store_misuse: 'internal_error',
  store_unique: 'conflict',
  store_constraint: 'bad_input',
  store_failed: 'internal_error',
  migration_failed: 'internal_error',
  migration_invalid: 'internal_error',
  migration_not_portable: 'internal_error',
  migration_checksum_mismatch: 'internal_error',
  migration_out_of_order: 'internal_error',
  migration_unknown_applied: 'internal_error',
  boot_record_conflict: 'conflict',
  boot_record_invalid: 'internal_error',
});

export class StoreError extends Error {
  constructor(code, message, { cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'StoreError';
    this.code = code;
    this.apiCode = STORE_ERROR_API_CODES[code] ?? 'internal_error';
  }
}

// Turns an engine error into a StoreError. Errors that already are StoreErrors pass through.
export function mapSqliteError(error) {
  if (error instanceof StoreError) return error;
  const message = String(error?.message ?? error);
  const primary = Number.isInteger(error?.errcode) ? error.errcode & 0xff : null;
  if (primary === 5 || primary === 6 || /database is locked|database table is locked/i.test(message)) {
    return new StoreError('store_busy', 'the system store is locked by another writer', { cause: error });
  }
  if (primary === 19 || /constraint failed/i.test(message)) {
    const unique =
      error?.errcode === 2067 || error?.errcode === 1555 || /UNIQUE constraint failed|PRIMARY KEY/i.test(message);
    return new StoreError(unique ? 'store_unique' : 'store_constraint', message, { cause: error });
  }
  return new StoreError('store_failed', message, { cause: error });
}
