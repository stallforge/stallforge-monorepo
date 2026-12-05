// Test support: PgBouncer in transaction mode in front of a test server. Trust authentication on
// loopback; no password exists. Answers null when the image is not present locally. The container is
// labeled and registered through the shared test helper when a run is supplied.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

export const PGBOUNCER_IMAGE = process.env.PGBOUNCER_TEST_IMAGE ?? 'edoburu/pgbouncer:v1.23.1-p1';
const imagePresent = () => spawnSync('docker', ['image', 'inspect', PGBOUNCER_IMAGE], { stdio: 'ignore' }).status === 0;
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {net.AddressInfo} */ (server.address());
      server.close(() => resolve(address.port));
    });
  });

/**
 * @param {{ host: string, port: string | number, database: string, users: string[], run?: { label: string, namePrefix: string, logDir?: string, register: Function, unregister: Function, wait: Function } }} options
 */
export async function startPgBouncer({ host, port, database, users, run }) {
  if (!imagePresent()) return null;
  // Docker on this host only mounts under the home tree; /tmp is refused.
  const base = run?.logDir ?? path.join(os.homedir(), '.cache', 'sft-test');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'pgb-'));
  fs.chmodSync(dir, 0o755);
  const listen = await freePort();
  // Reach the host-published Postgres port from the pooler container (works without true host networking).
  const upstreamHost = host === '127.0.0.1' || host === 'localhost' || host === '::1' ? 'host.docker.internal' : host;
  fs.writeFileSync(
    path.join(dir, 'pgbouncer.ini'),
    [
      '[databases]',
      `${database} = host=${upstreamHost} port=${port}`,
      '',
      '[pgbouncer]',
      'listen_addr = 0.0.0.0',
      `listen_port = ${listen}`,
      'auth_type = trust',
      'auth_file = /cfg/userlist.txt',
      'pool_mode = transaction',
      'max_client_conn = 100',
      'default_pool_size = 2',
      'ignore_startup_parameters = extra_float_digits,options',
      'unix_socket_dir =',
      'server_tls_sslmode = disable',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(dir, 'userlist.txt'), users.map((user) => `"${user}" ""\n`).join(''));
  const name = run ? `${run.namePrefix}pgb` : `pgb-${randomBytes(4).toString('hex')}`;
  const resourceId = `pgbouncer-${name}`;
  const stop = () => {
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    fs.rmSync(dir, { recursive: true, force: true });
    run?.unregister?.(resourceId);
  };
  if (run) {
    run.register({
      kind: 'container',
      id: resourceId,
      name,
      cleanup: stop,
    });
  }
  const args = [
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '-p',
    `127.0.0.1:${listen}:${listen}`,
    '--add-host',
    'host.docker.internal:host-gateway',
    '-v',
    `${dir}:/cfg:ro`,
    '--entrypoint',
    'pgbouncer',
  ];
  if (run?.label) args.splice(5, 0, '--label', run.label);
  args.push(PGBOUNCER_IMAGE, '/cfg/pgbouncer.ini');
  const started = spawnSync('docker', args, { encoding: 'utf8' });
  if (started.status !== 0) {
    stop();
    return null;
  }
  return {
    port: listen,
    stop,
    async url(user) {
      const url = `postgresql://${user}@127.0.0.1:${listen}/${database}`;
      const wait = run?.wait
        ? (what, ms, fn) => run.wait(what, ms, fn)
        : async (_what, _ms, fn) => {
            for (let i = 0; i < 40; i += 1) {
              const value = await fn();
              if (value) return value;
              await new Promise((done) => setTimeout(done, 500));
            }
            return null;
          };
      let last;
      const ready = await wait('pgbouncer ready', 20_000, async () => {
        const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
        try {
          await client.connect();
          await client.query('SELECT 1');
          await client.end();
          return url;
        } catch (error) {
          last = error;
          await client.end().catch(() => {});
          return false;
        }
      }).catch((error) => {
        last = error;
        return null;
      });
      if (ready) return ready;
      const logs = spawnSync('docker', ['logs', '--tail', '15', name], { encoding: 'utf8' });
      stop();
      throw new Error(`the pooler did not become ready: ${last?.message ?? last}\n${logs.stdout}${logs.stderr}`);
    },
  };
}
