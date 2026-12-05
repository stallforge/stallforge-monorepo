// Opens the system store, runs the core migrations (plus any extra sources) and makes sure a boot record exists.
import { initBootRecord } from './boot-record.mjs';
import { CORE_MIGRATIONS_DIR, loadCoreMigrations, runMigrations } from './migrate.mjs';
import { openSystemStore } from './sqlite-store.mjs';

export { flipBootRecord, initBootRecord, readBootRecord } from './boot-record.mjs';
export { STORE_ERROR_API_CODES, StoreError } from './errors.mjs';
export {
  LOCK_STRATEGIES,
  lockKeyFor,
  resolveTimeouts,
  strategyFor,
  TIMEOUT_CAPS,
  TIMEOUT_DEFAULTS,
} from './lock-strategies.mjs';
export {
  CORE_MIGRATIONS_DIR,
  CORE_NAMESPACE,
  checksumOf,
  loadCoreMigrations,
  loadPostgresMigrations,
  POSTGRES_MIGRATIONS_DIR,
  POSTGRES_NAMESPACE,
  runMigrations,
} from './migrate.mjs';
export { newId, normalizeEmail, nowIso } from './normalize.mjs';
export { findDialectProblems } from './portable.mjs';
export { openSystemStore } from './sqlite-store.mjs';

// Returns { store, applied, bootRecord }. On any failure the store is closed and the error is rethrown.
export async function prepareSystemStore({
  dataDir,
  filePath,
  sources = [],
  coreDir = CORE_MIGRATIONS_DIR,
  busyTimeoutMs,
  onHookError,
  now,
} = {}) {
  const store = await openSystemStore({ dataDir, filePath, busyTimeoutMs, onHookError });
  try {
    const { applied } = await runMigrations(store, { sources: [loadCoreMigrations(coreDir), ...sources], now });
    const bootRecord = await store.transaction((tx) =>
      initBootRecord(tx, { provider: 'sqlite', connectionRef: 'file:system.db', now }),
    );
    return { store, applied, bootRecord };
  } catch (error) {
    await store.close();
    throw error;
  }
}
