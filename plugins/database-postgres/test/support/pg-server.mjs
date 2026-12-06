// Test support: one real PostgreSQL per run. PG_TEST_ADMIN_URL selects an existing server (CI service
// container); otherwise a throwaway postgres:<major> container is started on a random loopback port.
// Authentication is trust on loopback, so no password exists anywhere. Without Docker the helper answers
// `null` and the tests report "not run". Resources are registered with the shared test helper before creation.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { brand } from '../../../../packages/contracts/src/brand/index.mjs';
import { createRun } from '../../../../scripts/lib/test-resources.mjs';

const pgMajorEnv = `${brand.slug.toUpperCase()}_TEST_PG_VERSION`;

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const sh = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options });
const quote = (name) => `"${name.replace(/"/g, '""')}"`;
const shortId = (runId) => runId.replace(/[^a-z0-9]/gi, '').slice(-8);

export const dockerAvailable = () => spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
export const opensslAvailable = () => spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;

// Makes a self-signed CA and a server certificate for localhost and 127.0.0.1 in a temporary folder.
export function makeCertificates() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-tls-'));
  const run = (...args) => sh('openssl', args, { cwd: dir });
  run(
    'req',
    '-new',
    '-x509',
    '-nodes',
    '-days',
    '2',
    '-newkey',
    'rsa:2048',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
    '-subj',
    '/CN=test-ca',
  );
  run(
    'req',
    '-new',
    '-nodes',
    '-newkey',
    'rsa:2048',
    '-keyout',
    'server.key',
    '-out',
    'server.csr',
    '-subj',
    '/CN=localhost',
  );
  fs.writeFileSync(path.join(dir, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  run(
    'x509',
    '-req',
    '-in',
    'server.csr',
    '-CA',
    'ca.crt',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-out',
    'server.crt',
    '-days',
    '2',
    '-extfile',
    'ext.cnf',
  );
  run(
    'req',
    '-new',
    '-x509',
    '-nodes',
    '-days',
    '2',
    '-newkey',
    'rsa:2048',
    '-keyout',
    'other.key',
    '-out',
    'other.crt',
    '-subj',
    '/CN=other-ca',
  );
  return {
    dir,
    caPem: fs.readFileSync(path.join(dir, 'ca.crt'), 'utf8'),
    otherCaPem: fs.readFileSync(path.join(dir, 'other.crt'), 'utf8'),
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** @type {Map<string, Promise<any>>} */
const shared = new Map();

/**
 * Starts ONE labeled PostgreSQL server per (major, tls) key for the process, via the shared helper.
 * @param {{ major?: number, tls?: boolean }} [options]
 */
export async function startPostgres({
  major = Number(process.env.PG_TEST_MAJOR ?? process.env[pgMajorEnv] ?? 18),
  tls = false,
} = {}) {
  const key = `${major}:${tls ? 'tls' : 'plain'}`;
  if (shared.has(key)) return shared.get(key);

  const promise = (async () => {
    let adminUrl = process.env.PG_TEST_ADMIN_URL;
    if (adminUrl && tls) return null; // a shared server cannot be switched to TLS
    if (!adminUrl && !dockerAvailable()) return null;

    const run = createRun({
      name: tls ? 'pg-tls' : 'pg',
      logRoot: path.join(monorepoRoot, '.test-logs'),
    });
    const uninstallSignals = run.installSignalHandlers();
    let name = null;
    let certs = null;
    const short = shortId(run.runId);

    try {
      if (!adminUrl) {
        name = `${run.namePrefix}pg${major}${tls ? 'tls' : ''}`;
        run.register({
          kind: 'container',
          id: `pg-container-${key}`,
          name,
          cleanup: () => {
            if (name) spawnSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' });
            certs?.remove();
          },
        });
        const args = [
          'create',
          '--name',
          name,
          '--label',
          run.label,
          '-p',
          '127.0.0.1::5432',
          '-e',
          'POSTGRES_HOST_AUTH_METHOD=trust',
        ];
        if (tls) {
          certs = makeCertificates();
          args.push(
            `postgres:${major}`,
            'sh',
            '-c',
            'mkdir -p /tls && cp /staging/server.crt /staging/server.key /tls/ && chown postgres:postgres /tls/* && chmod 600 /tls/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key',
          );
        } else {
          args.push(`postgres:${major}`, 'postgres', '-c', 'max_connections=200');
        }
        sh('docker', args);
        if (tls) sh('docker', ['cp', certs.dir, `${name}:/staging`]);
        sh('docker', ['start', name]);
        const mapping = sh('docker', ['port', name, '5432/tcp']).trim().split('\n')[0];
        const port = mapping.split(':').pop();
        adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
      }

      if (!tls || !certs) {
        await run.wait('postgres ready', 90_000, async () => {
          const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
          try {
            await client.connect();
            await client.query('SELECT 1');
            await client.end();
            return true;
          } catch {
            await client.end().catch(() => {});
            return false;
          }
        });
      } else {
        await run.wait('postgres tls ready', 90_000, async () => {
          const client = new pg.Client({
            connectionString: adminUrl,
            ssl: { rejectUnauthorized: false },
            connectionTimeoutMillis: 2000,
          });
          try {
            await client.connect();
            await client.query('SELECT 1');
            await client.end();
            return true;
          } catch {
            await client.end().catch(() => {});
            return false;
          }
        });
      }

      const admin = async (sql, params = []) => {
        const client = new pg.Client({
          connectionString: adminUrl,
          ssl: tls ? { rejectUnauthorized: false } : undefined,
        });
        await client.connect();
        try {
          return await client.query(sql, params);
        } finally {
          await client.end();
        }
      };
      const base = (user, database) => `postgresql://${user}@${new URL(adminUrl).host}/${database}`;
      const serverMajor = Number((await admin('SHOW server_version_num')).rows[0].server_version_num.slice(0, 2));
      let dbSeq = 0;

      return {
        adminUrl,
        containerName: name,
        major: serverMajor,
        run,
        tls: certs ? { caPem: certs.caPem, otherCaPem: certs.otherCaPem } : undefined,
        admin,
        /** A fresh database with an owner role and a runtime role (no superuser, no BYPASSRLS). */
        async makeDatabase(suite = 'db') {
          dbSeq += 1;
          const id = `${short}${dbSeq.toString(36)}`;
          const owner = `own_${id}`;
          const runtime = `rt_${id}`;
          const safeSuite = String(suite)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '')
            .slice(0, 12);
          const database = `sft_${short}_${safeSuite || 'db'}_${dbSeq}`;
          if (process.env.PG_TEST_ADMIN_URL && !database.startsWith('sft_')) {
            throw new Error('external servers only receive databases whose names start with sft_');
          }
          const resourceId = `pg-db-${database}`;
          run.register({
            kind: 'database',
            id: resourceId,
            name: database,
            cleanup: async () => {
              try {
                await admin(`DROP DATABASE IF EXISTS ${quote(database)} WITH (FORCE)`);
              } catch {
                /* already gone */
              }
              try {
                await admin(`DROP ROLE IF EXISTS ${quote(runtime)}`);
              } catch {
                /* already gone */
              }
              try {
                await admin(`DROP ROLE IF EXISTS ${quote(owner)}`);
              } catch {
                /* already gone */
              }
            },
          });
          await admin(`CREATE ROLE ${quote(owner)} LOGIN`);
          await admin(`CREATE ROLE ${quote(runtime)} LOGIN`);
          await admin(`CREATE DATABASE ${quote(database)} OWNER ${quote(owner)}`);
          await admin(`REVOKE ALL ON DATABASE ${quote(database)} FROM PUBLIC`);
          await admin(`GRANT CONNECT ON DATABASE ${quote(database)} TO ${quote(runtime)}`);
          const client = new pg.Client({
            connectionString: base('postgres', database),
            ssl: tls ? { rejectUnauthorized: false } : undefined,
          });
          await client.connect();
          await client.query(`ALTER SCHEMA public OWNER TO ${quote(owner)}`);
          await client.query(`GRANT USAGE ON SCHEMA public TO ${quote(runtime)}`);
          await client.end();
          return {
            owner,
            runtime,
            database,
            ownerUrl: base(owner, database),
            runtimeUrl: base(runtime, database),
            adminDatabaseUrl: base('postgres', database),
            async drop() {
              await admin(`DROP DATABASE IF EXISTS ${quote(database)} WITH (FORCE)`);
              await admin(`DROP ROLE IF EXISTS ${quote(runtime)}`);
              await admin(`DROP ROLE IF EXISTS ${quote(owner)}`);
              run.unregister(resourceId);
            },
          };
        },
        async stop() {
          uninstallSignals();
          await run.cleanupAll();
          run.summary();
          run.leakCheck();
          shared.delete(key);
        },
      };
    } catch (error) {
      uninstallSignals();
      await run.cleanupAll().catch(() => {});
      run.summary();
      shared.delete(key);
      throw error;
    }
  })();

  shared.set(key, promise);
  const result = await promise;
  if (result === null) shared.delete(key);
  return result;
}

// The connection descriptor the host would send for a plain loopback test database.
export const plainConnection = (database) => ({
  runtime_url: database.runtimeUrl,
  owner_url: database.ownerUrl,
  pooled: false,
  tls_mode: 'plain-local',
});
