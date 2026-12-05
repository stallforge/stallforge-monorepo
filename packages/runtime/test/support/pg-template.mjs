// Per-process template databases and one shared runtime role for Postgres tests.
import { randomBytes } from 'node:crypto';
import { after } from 'node:test';
import kitchenSink from '#contracts/fixtures/plugins/kitchen-sink/plugin.json' with { type: 'json' };
import { createPostgresDataBackend } from '../../src/data/postgres-backend.mjs';
import {
  assertDroppableDatabaseName,
  dropDatabase,
  noteCreatedDatabase,
  openSlot,
  pgTestRun,
  scratchDatabase,
  shortRunId,
} from '../database/pg-slot.mjs';

const PLUGIN = 'shop';
const adminUrl = () => process.env.PG_TEST_URL ?? '';
const adminConnection = () => ({
  runtime_url: adminUrl(),
  owner_url: adminUrl(),
  pooled: false,
  tls_mode: 'plain-local',
  local: true,
});

/** @type {Map<string, Promise<{ name: string, external: boolean }>>} */
const templates = new Map();
/** @type {Promise<{ name: string, password: string } | null> | null} */
let rolePromise = null;
/** @type {Set<string>} */
const ownTemplateNames = new Set();

const withUser = (url, user, password) => {
  const next = new URL(url);
  next.username = user;
  next.password = password;
  return next.toString();
};

const withDatabase = (url, name) => {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
};

const sanitizeKey = (key) =>
  String(key)
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .slice(0, 40)
    .toLowerCase();

export const cloneStatement = (name, templateName) => `CREATE DATABASE "${name}" TEMPLATE "${templateName}"`;

export async function sharedRuntimeRole() {
  if (process.env.PG_TEST_RUNTIME_URL) {
    rolePromise ??= Promise.resolve(null);
    return rolePromise;
  }
  rolePromise ??= (async () => {
    const name = `sft_rt_${process.pid}_${randomBytes(4).toString('hex')}`;
    const password = randomBytes(18).toString('base64url');
    const slot = await openSlot();
    try {
      await slot.call('query', {
        connection: adminConnection(),
        role: 'owner',
        sql: `CREATE ROLE "${name}" LOGIN PASSWORD '${password.replace(/'/g, "''")}'`,
        params: [],
        mode: 'run',
      });
    } finally {
      await slot.close().catch(() => {});
    }
    return { name, password };
  })();
  return rolePromise;
}

export async function ensureTemplate({ key, build }) {
  const external = process.env.PG_TEST_TEMPLATE;
  if (external) {
    const slot = await openSlot();
    try {
      const found = await slot.call('query', {
        connection: adminConnection(),
        role: 'owner',
        sql: `SELECT 1 AS ok FROM pg_database WHERE datname = ?`,
        params: [external],
        mode: 'one',
      });
      if (found.rows.length === 0) {
        throw new Error(`PG_TEST_TEMPLATE database "${external}" does not exist`);
      }
    } finally {
      await slot.close().catch(() => {});
    }
    return { name: external, external: true };
  }

  if (!templates.has(key)) {
    templates.set(
      key,
      (async () => {
        const name = assertDroppableDatabaseName(`sft_${shortRunId}_tpl_${sanitizeKey(key)}`);
        const resourceId = `db-${name}`;
        pgTestRun.register({
          kind: 'database',
          id: resourceId,
          name,
          cleanup: async () => {
            const cleaner = await openSlot().catch(() => null);
            if (!cleaner) return;
            try {
              await dropDatabase(cleaner, name);
            } catch {
              /* best-effort */
            } finally {
              await cleaner.close().catch(() => {});
            }
          },
        });
        try {
          await build(name);
          ownTemplateNames.add(name);
        } catch (error) {
          pgTestRun.unregister(resourceId);
          throw error;
        }
        return { name, external: false };
      })(),
    );
  }
  return templates.get(key);
}

/** Build a declared kitchen-sink template for the given RLS mode. */
export async function buildDeclaredTemplate(name, { rowLevelSecurity }) {
  const slot = await openSlot();
  const admin = adminConnection();
  const adminSql = (sql, params = []) =>
    slot.call('query', { connection: admin, role: 'owner', sql, params, mode: 'run' });

  await adminSql(`CREATE DATABASE "${name}"`);
  noteCreatedDatabase();

  const role = await sharedRuntimeRole();
  if (role) {
    await adminSql(`GRANT CONNECT ON DATABASE "${name}" TO "${role.name}"`);
  }

  const ownerUrl = withDatabase(adminUrl(), name);
  const runtimeUrl = role
    ? withUser(withDatabase(adminUrl(), name), role.name, role.password)
    : withDatabase(process.env.PG_TEST_RUNTIME_URL, name);
  const connection = {
    runtime_url: runtimeUrl,
    owner_url: ownerUrl,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  const call = (handler, input) => slot.call(handler, { role: 'runtime', ...input, connection });
  const ownerCall = (handler, input) => {
    const r = handler === 'query' || handler === 'begin' || handler === 'migrate' ? 'owner' : 'runtime';
    return slot.call(handler, { ...input, connection, role: r });
  };

  await adminSql(`GRANT USAGE ON SCHEMA public TO "${role?.name ?? 'PUBLIC'}"`).catch(() => undefined);

  const backend = createPostgresDataBackend({ call, ownerCall, rowLevelSecurity });
  await backend.declare(PLUGIN, kitchenSink.tables);

  if (role) {
    await ownerCall('query', {
      sql: `SELECT 1 FROM grant_runtime_role(?) AS granted`,
      params: [role.name],
      mode: 'one',
    }).catch(async () => {
      await adminSql(
        `DO $$ DECLARE r record; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', r.tablename, '${role.name}'); END LOOP; END $$`,
      );
    });
  }

  await backend.close().catch(() => {});
  // Close every session on the template before any clone.
  await slot.close().catch(() => {});
}

export async function templateFor(rowLevelSecurity, template) {
  if (template && typeof template === 'object' && template.key && typeof template.build === 'function') {
    return ensureTemplate(template);
  }
  if (template === 'none') return null;
  const key = rowLevelSecurity ? 'declared-rls' : 'declared-plain';
  return ensureTemplate({
    key,
    build: (name) => buildDeclaredTemplate(name, { rowLevelSecurity }),
  });
}

export async function dropProcessResources() {
  const slot = await openSlot().catch(() => null);
  if (!slot) return;
  try {
    for (const name of [...ownTemplateNames]) {
      await dropDatabase(slot, name);
      ownTemplateNames.delete(name);
      pgTestRun.unregister(`db-${name}`);
    }
    templates.clear();
    const role = rolePromise ? await rolePromise.catch(() => null) : null;
    if (role?.name) {
      await slot
        .call('query', {
          connection: adminConnection(),
          role: 'owner',
          sql: `DROP ROLE IF EXISTS "${role.name}"`,
          params: [],
          mode: 'run',
        })
        .catch(() => {});
      rolePromise = null;
    }
  } finally {
    await slot.close().catch(() => {});
  }
}

after(async () => {
  await dropProcessResources().catch(() => {});
});

process.on('exit', () => {
  // Best-effort note: leftover templates are removed by the runner sweep.
});

// Re-export for callers that already have a slot and want a named empty DB for custom builds.
export { scratchDatabase };
