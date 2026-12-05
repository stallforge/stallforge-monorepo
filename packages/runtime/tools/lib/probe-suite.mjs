// Suite and dry-run cutover steps for the vendor probe.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import kitchenSink from '#contracts/fixtures/plugins/kitchen-sink/plugin.json' with { type: 'json' };
import { dataBackendCases } from '#contracts/src/data-api/conformance-cases.mjs';
import { createCutover } from '../../src/cutover/engine.mjs';
import { makeOpenTarget } from '../../src/cutover/target.mjs';
import { createPostgresDataBackend } from '../../src/data/postgres-backend.mjs';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createLogger } from '../../src/log/index.mjs';
import { resolveKeyring } from '../../src/secrets/keyring.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { createAnchorStore } from '../../src/store/retired-store.mjs';

const SUITE_PREFIXES = ['insert', 'get', 'update', 'delete', 'list', 'adjust', 'batch'];
const PLUGIN = 'shop';

/**
 * @param {{ handlers: Record<string, Function>, connection: object }} input
 */
export async function runDataSuite({ handlers, connection }) {
  const call = (handler, input) => handlers[handler]({ role: 'runtime', ...input, connection });
  const ownerCall = (handler, input) => {
    const role = handler === 'query' || handler === 'begin' || handler === 'migrate' ? 'owner' : 'runtime';
    return handlers[handler]({ ...input, connection, role });
  };
  const dropTables = async () => {
    await ownerCall('query', {
      sql: `DO $$ DECLARE r record; BEGIN
        FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema()
        LOOP EXECUTE format('DROP TABLE IF EXISTS %I CASCADE', r.tablename); END LOOP; END $$`,
      params: [],
      mode: 'run',
    }).catch(() => undefined);
  };
  const cases = dataBackendCases.filter((item) => SUITE_PREFIXES.some((prefix) => item.id.startsWith(prefix)));
  const failed = [];
  let passed = 0;
  try {
    for (const item of cases) {
      await dropTables();
      const backend = createPostgresDataBackend({ call, ownerCall, rowLevelSecurity: true });
      try {
        await backend.declare(PLUGIN, kitchenSink.tables);
        const runtimeRole = (() => {
          try {
            const url = /** @type {{ runtime_url?: string }} */ (connection).runtime_url;
            return url ? decodeURIComponent(new URL(url).username) : null;
          } catch {
            return null;
          }
        })();
        if (runtimeRole) {
          await ownerCall('query', {
            sql: `SELECT 1 FROM grant_runtime_role(?) AS granted`,
            params: [runtimeRole],
            mode: 'one',
          }).catch(async () => {
            await ownerCall('query', {
              sql: `DO $$ DECLARE r record; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', r.tablename, '${runtimeRole}'); END LOOP; END $$`,
              params: [],
              mode: 'run',
            });
          });
        }
        const h = {
          backend,
          A: { tenant: 'probe-a', store: 'store-a' },
          B: { tenant: 'probe-b', store: 'store-b' },
          prepare: async () => undefined,
          nullScope: { tenant: null, store: null },
        };
        await item.run(h);
        passed += 1;
      } catch {
        failed.push(item.id);
      } finally {
        await backend.close().catch(() => {});
      }
    }
  } finally {
    await dropTables();
  }
  return { passed, failed, total: cases.length };
}

/**
 * @param {{ handlers: Record<string, Function>, connection: object, plugin: string }} input
 */
export async function runCutoverDryRun({ handlers, connection, plugin }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-cutover-'));
  try {
    const keyring = await resolveKeyring({
      masterKey: `ktest:${randomBytes(32).toString('base64')}`,
      masterKeyPrevious: null,
      dataDir: dir,
      firstInstall: true,
    });
    const { store } = await prepareSystemStore({ dataDir: dir });
    // Seed a few rows in an existing core table so the dry run has something to copy.
    await store
      .run(
        `INSERT INTO audit_log (id, at, actor_type, actor_id, action, target, outcome, details, request_id)
         VALUES (?, datetime('now'), 'system', NULL, 'probe.seed', 'probe', 'success', '{}', NULL)`,
        [`probe-${randomBytes(6).toString('hex')}`],
      )
      .catch(async () => {
        // Schema varies; empty core tables are enough for a dry-run schema+copy pass.
      });
    const anchor = createAnchorStore(store);
    const gate = createWriteGate({ logger: createLogger({ level: 'error' }), drainMs: 1000 });
    const openTarget = makeOpenTarget({
      callFor: (_name, handler, input) => handlers[handler](input),
      keyring,
    });
    const cutover = createCutover({
      anchor,
      gate,
      keyring,
      audit: { recordNow: async () => undefined },
      openTarget,
      logger: createLogger({ level: 'error' }),
      activate: async () => ({ activated: true, restart_required: false }),
    });
    await cutover.run({ connection, plugin, dryRun: true });
    await store.close();
    return { ok: true };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
