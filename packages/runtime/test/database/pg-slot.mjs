// @ts-nocheck
// Test support: the built database plugin bundle over a real PostgreSQL server.
//   PG_PLUGIN_BUNDLE      path of the built single-file bundle
//   PG_TEST_URL           a superuser connection to a server where tests may create and drop scratch databases
//   PG_TEST_POOLED_URL    optional: the same server through a transaction-mode pooler that serves any database
// A missing variable skips the PostgreSQL tests; they are then reported as not run with the reason.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRun } from '../../../../scripts/lib/test-resources.mjs';
import { createProviderStore } from '../../src/database/provider.mjs';

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const pgSlotRun = createRun({ name: 'pgslot', logRoot: path.join(monorepoRoot, '.test-logs') });
export const shortRunId = pgSlotRun.runId.split('-').at(-1);
export const pgTestRun = pgSlotRun;

/** Scratch and template databases must use a controlled prefix; never drop arbitrary names. */
const ALLOWED_DB = /^(?:sft_[0-9a-f]{8}_[a-z0-9_]+|conf_slot_[0-9]{1,2}|conf_tpl_[0-9]{1,2})$/;
export function assertDroppableDatabaseName(name) {
  if (!ALLOWED_DB.test(name)) {
    throw new Error(`refusing to drop a database without a test naming pattern: ${name}`);
  }
  return name;
}

const bundle = process.env.PG_PLUGIN_BUNDLE ?? '';
const adminUrl = process.env.PG_TEST_URL ?? '';
const pooledUrl = process.env.PG_TEST_POOLED_URL ?? '';

export const pgAvailable = (() => {
  if (bundle === '' || !fs.existsSync(bundle))
    return { ok: false, reason: 'PG_PLUGIN_BUNDLE is not set or the file is missing' };
  if (adminUrl === '') return { ok: false, reason: 'PG_TEST_URL is not set' };
  return { ok: true, reason: '' };
})();
export const pooledAvailable = pgAvailable.ok && pooledUrl !== '';
export const skipPg = pgAvailable.ok ? false : `not run: ${pgAvailable.reason}`;
export const skipPooled = pooledAvailable ? false : 'not run: PG_TEST_POOLED_URL is not set';

let instances = 0;
let createdDatabases = 0;
let clonedDatabases = 0;

export const dbCounters = () => ({ created: createdDatabases, cloned: clonedDatabases });
export const noteCreatedDatabase = () => {
  createdDatabases += 1;
};
export const noteClonedDatabase = () => {
  clonedDatabases += 1;
};

if (process.env.PG_TIMING_FILE) {
  process.on('exit', () => {
    try {
      const file = pathFromArgv(process.argv[1]);
      fs.appendFileSync(
        process.env.PG_TIMING_FILE,
        `${JSON.stringify({ file, created: createdDatabases, cloned: clonedDatabases })}\n`,
      );
    } catch {
      /* timing is best-effort */
    }
  });
}

function pathFromArgv(entry) {
  if (!entry) return '';
  const root = process.cwd();
  const abs = path.isAbsolute(entry) ? entry : path.join(root, entry);
  return abs.startsWith(root) ? path.relative(root, abs).split(path.sep).join('/') : entry.split(path.sep).join('/');
}

/** A fresh instance of the bundle (its own pools and transaction table), so closing one never touches another. */
export async function openSlot() {
  if (!pgAvailable.ok) throw new Error(pgAvailable.reason);
  instances += 1;
  const module = await import(`${pathToFileURL(bundle).href}?instance=${instances}`);
  const call = (handler, input) => {
    const fn = module.handlers[handler];
    if (typeof fn !== 'function') throw new Error(`the bundle has no handler ${handler}`);
    return fn(input);
  };
  return {
    call,
    handlers: module.handlers,
    close: async () => {
      await module.handlers.close({});
      await module.default.dispose?.();
    },
  };
}

const withDatabase = (url, name) => {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
};
const describe = (url, pooled) => ({ runtime_url: url, owner_url: url, pooled, tls_mode: 'plain-local' });

/**
 * Creates a scratch database; drop() removes it. `connection` is direct; `pooledConnection` goes through the pooler.
 * Pass `{ template }` to clone an existing database (file copy) instead of creating empty.
 * Pass `{ name }` to use a fixed database name (template builds).
 */
export async function scratchDatabase(slot, { template, name: fixedName } = {}) {
  const name = assertDroppableDatabaseName(fixedName ?? `sft_${shortRunId}_${randomBytes(4).toString('hex')}`);
  const admin = describe(adminUrl, false);
  const sql = (text) => slot.call('query', { connection: admin, role: 'owner', sql: text, params: [], mode: 'run' });
  const resourceId = `db-${name}`;
  pgSlotRun.register({
    kind: 'database',
    id: resourceId,
    name,
    cleanup: async () => {
      const cleaner = await openSlot().catch(() => null);
      if (!cleaner) return;
      try {
        await dropDatabase(cleaner, name);
      } catch {
        /* best-effort sweep */
      } finally {
        await cleaner.close().catch(() => {});
      }
    },
  });
  try {
    if (template) {
      await sql(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
      clonedDatabases += 1;
    } else {
      await sql(`CREATE DATABASE "${name}"`);
      createdDatabases += 1;
    }
  } catch (error) {
    pgSlotRun.unregister(resourceId);
    throw error;
  }
  return {
    name,
    connection: describe(withDatabase(adminUrl, name), false),
    pooledConnection: pooledAvailable ? describe(withDatabase(pooledUrl, name), true) : null,
    drop: async () => {
      // End this slot's pools first so FORCE is rarely needed (avoids 57P01 on live clients).
      await slot.call('close', {}).catch(() => {});
      await dropDatabase(slot, name);
      pgSlotRun.unregister(resourceId);
    },
  };
}

/** Plain DROP first; forced DROP only when sessions remain. */
export async function dropDatabase(slot, name) {
  assertDroppableDatabaseName(name);
  const admin = describe(adminUrl, false);
  const sql = (text) => slot.call('query', { connection: admin, role: 'owner', sql: text, params: [], mode: 'run' });
  const soft = await sql(`DROP DATABASE IF EXISTS "${name}"`)
    .then(() => true)
    .catch(() => false);
  if (!soft) await sql(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
  pgSlotRun.unregister(`db-${name}`);
  return soft;
}

/** Opens a provider store on a fresh scratch database; everything is closed and dropped when the test ends. */
export async function newProviderStore(t, options = {}) {
  const pooled = options.pooled === true;
  /** @type {'owner' | 'runtime'} */
  const role = options.role === 'runtime' ? 'runtime' : 'owner';
  const onHookError = options.onHookError;
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const connection = pooled ? database.pooledConnection : database.connection;
  const store = await createProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection,
    role,
    onHookError,
  });
  t.after(async () => {
    await store.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await scratchDatabaseDrop(cleaner, database.name);
    } finally {
      await cleaner.close();
    }
  });
  return { store, slot, database, connection, call: (handler, input) => slot.call(handler, input) };
}

async function scratchDatabaseDrop(slot, name) {
  await dropDatabase(slot, name);
}
