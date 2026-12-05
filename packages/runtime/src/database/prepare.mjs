// Opens a provider store and brings its schema up to date with the owner role. Used by the cutover and the boot path.
import { loadCoreMigrations, loadPostgresMigrations, runMigrations } from '../store/migrate.mjs';
import { createProviderStore } from './provider.mjs';

/**
 * @param {{
 *   call: (handler: string, input: object, options?: { timeoutMs?: number }) => Promise<any>,
 *   connection: object | null,
 *   sources?: Array<{ namespace: string, steps: Array<{ id: string, name?: string, sql: string }> }>,
 *   coreDir?: string,
 *   postgresDir?: string,
 *   lock?: string,
 *   timeouts?: { lockTimeoutMs?: number, statementTimeoutMs?: number },
 *   now?: () => string,
 *   onHookError?: (error: unknown) => void,
 * }} options
 */
export async function prepareProviderStore({
  call,
  connection,
  sources = [],
  coreDir,
  postgresDir,
  lock,
  timeouts,
  now,
  onHookError,
}) {
  const store = await createProviderStore({ call, connection, role: 'owner', onHookError });
  try {
    const { applied, skipped } = await runMigrations(store, {
      sources: [loadCoreMigrations(coreDir), loadPostgresMigrations(postgresDir), ...sources],
      lock,
      timeouts,
      now,
    });
    return { store, applied, skipped };
  } catch (error) {
    await store.close();
    throw error;
  }
}
