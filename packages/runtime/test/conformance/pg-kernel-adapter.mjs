// Host adapter over a Postgres-active commerce kernel (same surface as the SQLite kernel adapter).
// Each create() builds a commerce instance through the worker cutover helper and drops it on close.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { errorAnswer, lowerHeaders } from '#sdk/host-contract';
import { envName } from '../../src/config/index.mjs';
import { conformanceAuditView } from '../../src/guard/audit-view.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { readManifest } from '../../src/loader/bundle.mjs';
import { dropDatabase, openSlot } from '../database/pg-slot.mjs';
import { createPhaseTimer } from '../support/conformance-timing.mjs';
import { pgEnv } from '../support/pg-env.mjs';
import { waitFor } from '../support/wait.mjs';
import { makeCommerceInstance } from '../worker/helpers.mjs';
import { pickSlot, templateNameFor } from './pg-slots.mjs';
import { checksumDirectory, restoreSlot } from './pg-snapshot.mjs';

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const PLATFORM_HEADERS = new Set([
  'content-type',
  'content-length',
  'date',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'vary',
  'x-content-type-options',
  'referrer-policy',
  'cache-control',
  'x-request-id',
  'api-version',
]);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const sorted = (list) => [...(list ?? [])].sort();
const coded = (code, message) => Object.assign(new Error(message), { code });
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const ignoreTerm = (error) => {
  const code = error?.code;
  const message = String(error?.message ?? error ?? '');
  return code === '57P01' || /Connection terminated unexpectedly/i.test(message);
};
/** @type {typeof process.emit | null} */
let originalEmit = null;
let emitGuards = 0;
function holdEmitGuard() {
  if (emitGuards === 0) {
    originalEmit = process.emit.bind(process);
    process.emit = /** @type {typeof process.emit} */ (
      (event, ...args) => {
        if (
          (event === 'uncaughtException' || event === 'unhandledRejection') &&
          ignoreTerm(/** @type {any} */ (args[0]))
        ) {
          return false;
        }
        return /** @type {typeof process.emit} */ (originalEmit)(event, ...args);
      }
    );
  }
  emitGuards += 1;
  return () => {
    emitGuards = Math.max(0, emitGuards - 1);
    if (emitGuards === 0 && originalEmit) {
      process.emit = originalEmit;
      originalEmit = null;
    }
  };
}

function prepareFolder(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
  const manifestBytes = fs.readFileSync(path.join(target, 'plugin.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const entry = {
    format: 1,
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    license: manifest.license,
    sdk: manifest.sdk,
    capabilities: sorted(manifest.capabilities),
    network_domains: sorted(manifest.network?.domains),
    slots: (manifest.slots ?? []).map(({ slot, mode }) => ({ slot, mode })),
    manifest: { file: 'plugin.json', sha256: sha(manifestBytes), bytes: manifestBytes.length },
    toolchain: { bundler: 'none', version: '0', format: 'esm', minify: false },
    source_tag: null,
  };
  if (manifest.entry !== undefined) {
    const bytes = fs.readFileSync(path.join(target, manifest.entry));
    entry.bundle = { file: manifest.entry, sha256: sha(bytes), bytes: bytes.length };
  }
  fs.writeFileSync(path.join(target, 'registry-entry.json'), `${JSON.stringify(entry, null, 2)}\n`);
}

function loaderOptions(context, limits) {
  return {
    network: { allowLoopback: true },
    backend: context.backend,
    hostOptions: context.hostOptions,
    scope: context.scope,
    ...(limits && Object.keys(limits).length > 0 ? { limits } : {}),
  };
}

export function createPgKernelAdapter() {
  /** @type {Set<string>} */
  const seenGroups = new Set();
  const wouldUseFresh = (group) => process.env.CONFORMANCE_FRESH === '1' || !group || !seenGroups.has(group);
  const markGroupSeen = (group) => {
    if (group) seenGroups.add(group);
  };

  const envCheck = pgEnv();
  if (!envCheck.ok) {
    const reason = envCheck.reason;
    return {
      name: 'kernel-postgres',
      async create() {
        throw Object.assign(new Error(reason), { code: 'pg_not_run' });
      },
      notRun: reason,
      wouldUseFresh,
      markGroupSeen,
    };
  }
  /** @type {Map<string, Awaited<ReturnType<typeof buildSnapshot>>>} */
  const snapshots = new Map();
  const slot = pickSlot();
  const snapshotRoot = path.join(os.tmpdir(), `conf-adapt-${process.pid}-${slot}`);
  fs.mkdirSync(snapshotRoot, { recursive: true });

  return {
    name: 'kernel-postgres',
    wouldUseFresh,
    markGroupSeen,
    async create({ limits, group = null, id: _id } = {}) {
      const hooks = [];
      const timer = createPhaseTimer();
      const t = {
        after(fn) {
          hooks.push(fn);
        },
      };
      const fresh = wouldUseFresh(group) || !snapshots.has(slot);
      let dataDir;
      let imageDir;
      let email;
      let password;
      let masterKey;
      let instanceEnv;
      if (fresh) {
        // Full cutover into the fixed slot name (boot record seals this URL).
        // Drop any leftover template from a prior process on this slot first.
        {
          const template = templateNameFor(slot);
          const scrub = await openSlot();
          try {
            const scrubConn = {
              runtime_url: process.env.PG_TEST_URL,
              owner_url: process.env.PG_TEST_URL,
              pooled: false,
              tls_mode: 'plain-local',
              local: true,
            };
            for (const name of [slot, template]) {
              await scrub
                .call('query', {
                  connection: scrubConn,
                  role: 'owner',
                  sql: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
                  params: [name],
                  mode: 'all',
                })
                .catch(() => undefined);
            }
            await dropDatabase(scrub, template);
            await dropDatabase(scrub, slot);
          } finally {
            await scrub.close().catch(() => {});
          }
        }
        const instance = await makeCommerceInstance(t, { databaseName: slot, keepDatabase: true });
        dataDir = instance.dataDir;
        imageDir = instance.imageDir;
        email = instance.admin.email;
        password = instance.admin.password;
        masterKey = instance.masterKey;
        instanceEnv = instance.env;
        if (process.env.CONFORMANCE_FRESH !== '1') {
          const template = templateNameFor(slot);
          const admin = await openSlot();
          try {
            const adminConn = {
              runtime_url: process.env.PG_TEST_URL,
              owner_url: process.env.PG_TEST_URL,
              pooled: false,
              tls_mode: 'plain-local',
              local: true,
            };
            const sql = (text, params = [], mode = 'run') =>
              admin.call('query', { connection: adminConn, role: 'owner', sql: text, params, mode });
            await sql(
              `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
              [slot],
              'all',
            ).catch(() => undefined);
            await dropDatabase(admin, template);
            await sql(`CREATE DATABASE "${template}" TEMPLATE "${slot}"`);
          } finally {
            await admin.close().catch(() => {});
          }
          const snapDir = path.join(snapshotRoot, 'snapshot-data');
          fs.rmSync(snapDir, { recursive: true, force: true });
          fs.cpSync(dataDir, snapDir, { recursive: true });
          const sharedImage = path.join(snapshotRoot, 'shared-image');
          fs.rmSync(sharedImage, { recursive: true, force: true });
          fs.cpSync(imageDir, sharedImage, { recursive: true });
          fs.writeFileSync(path.join(snapshotRoot, 'snapshot.sha256'), `${checksumDirectory(snapDir)}\n`);
          snapshots.set(slot, {
            template,
            snapshotDir: snapDir,
            imageDir: sharedImage,
            dataDir,
            connection: instance.connection,
            admin: instance.admin,
            masterKey,
            env: instanceEnv,
          });
        }
        if (group) seenGroups.add(group);
      } else {
        const snap = snapshots.get(slot);
        dataDir = path.join(snapshotRoot, `case-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        await restoreSlot({
          slot,
          template: snap.template,
          snapshotDir: snap.snapshotDir,
          dataDir,
          imageDir: snap.imageDir,
        });
        imageDir = path.join(dataDir, 'image');
        email = snap.admin.email;
        password = snap.admin.password;
        masterKey = snap.masterKey;
        instanceEnv = {
          ...snap.env,
          [envName('DATA_DIR')]: dataDir,
        };
      }
      const listFile = path.join(dataDir, 'plugins.json');
      const listed = JSON.parse(fs.readFileSync(listFile, 'utf8'));
      const known = new Set();
      const env = {
        ...instanceEnv,
        [envName('ADMIN_EMAIL')]: email,
        [envName('ADMIN_PASSWORD')]: password,
        [envName('MASTER_KEY')]: masterKey,
        [envName('HOST')]: '127.0.0.1',
        [envName('JOBS')]: 'inline',
        [envName('CACHE_POLL_MS')]: '1000',
        [envName('DATA_DIR')]: dataDir,
      };
      // createKernel takes port: 0; the config schema rejects PORT=0 in the environment.
      delete env[envName('PORT')];
      delete env.PORT;
      let kernel = null;
      let token = null;
      // DROP DATABASE WITH FORCE can surface 57P01 on idle pool sockets after shutdown.
      const releaseEmitGuard = holdEmitGuard();
      const writeList = () => fs.writeFileSync(listFile, `${JSON.stringify(listed, null, 2)}\n`);
      const call = (method, route, { headers = {}, body } = {}) =>
        new Promise((resolve, reject) => {
          const payload = body === undefined || body === null ? null : Buffer.from(JSON.stringify(body));
          const extra =
            payload === null ? {} : { 'content-type': 'application/json', 'content-length': payload.length };
          const req = http.request(
            { host: '127.0.0.1', port: kernel.address.port, method, path: route, headers: { ...headers, ...extra } },
            (res) => {
              const chunks = [];
              res.on('data', (chunk) => chunks.push(chunk));
              res.on('end', () =>
                resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }),
              );
            },
          );
          req.on('error', reject);
          req.end(payload ?? undefined);
        });
      const boot = async ({ timePhases = false } = {}) => {
        writeList();
        const startKernel = async () => {
          kernel = await createKernel({
            env,
            dataDir,
            imageDir,
            port: 0,
            host: '127.0.0.1',
            dormancy: 'off',
            write: () => {},
            createLoader: (context) => createKernelLoader(context, loaderOptions(context, limits)),
          });
          await kernel.start();
          // Host-conformance cases expect synchronous fan-out (delivered > 0). Commerce binds the
          // transactional outbox, which queues instead; clear it for this adapter surface only.
          kernel.loader.host.setOutbox(null);
        };
        if (timePhases) await timer.time('boot2', startKernel);
        else await startKernel();
        const signIn = async () => {
          const answer = await call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
          if (answer.status !== 200)
            throw new Error(`the adapter could not sign in (${answer.status}): ${answer.text}`);
          token = JSON.parse(answer.text).token;
        };
        if (timePhases) await timer.time('signIn', signIn);
        else await signIn();
      };
      const restart = async () => {
        if (kernel !== null) await kernel.shutdown('restart');
        kernel = null;
        await boot();
      };
      const core = () => kernel.loader.core;
      const host = () => kernel.loader.host;
      const settleBreaker = async () => {
        // Postgres deactivate (awaited dispose + registry/audit) can take longer than a burst of
        // setImmediate ticks; poll with a real deadline so audit() sees plugin_deactivated.
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          const pending = kernel.loader
            .states()
            .filter((row) => row.breaker?.state === 'open' && row.state === 'active');
          if (pending.length === 0) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      };
      await boot({ timePhases: true });
      timer.flush();
      return {
        async load(dir) {
          const peek = readJson(path.join(dir, 'plugin.json'));
          const name = typeof peek?.name === 'string' && NAME.test(peek.name) ? peek.name : null;
          if (name === null) {
            try {
              readManifest({ name: String(peek?.name ?? 'unnamed'), dir, trust: 'reviewed' });
            } catch (refusal) {
              return {
                name: null,
                state: 'refused',
                code: refusal.code ?? 'manifest_invalid',
                errors: refusal.details?.errors ?? [refusal.message],
              };
            }
            return {
              name: null,
              state: 'refused',
              code: 'manifest_invalid',
              errors: ['the manifest has no usable name'],
            };
          }
          if (known.has(name) || listed.some((item) => item.name === name && item.enabled))
            return { name, state: 'refused', code: 'conflict', errors: [`plugin ${name} is already loaded`] };
          const target = path.join(imageDir, name);
          prepareFolder(dir, target);
          listed.push({ name, dir: target, enabled: true, trust: 'official' });
          await restart();
          let view;
          try {
            view = core().get(name);
          } catch {
            view = undefined;
          }
          if (view?.state === 'active') {
            known.add(name);
            return { name, state: 'active', code: null, errors: [] };
          }
          listed.splice(
            listed.findIndex((item) => item.name === name),
            1,
          );
          const text = String(view?.message ?? view?.reason ?? 'the plugin was refused');
          return {
            name,
            state: 'refused',
            code: view?.code ?? 'precondition_failed',
            errors: [text.includes(name) ? text : `plugin ${name}: ${text}`],
          };
        },
        async unload(name) {
          if (!known.has(name)) return { state: 'absent', errors: [`plugin ${name} is not loaded`] };
          known.delete(name);
          const result = await core().deactivate(name, { reason: 'operator', actor: { type: 'system' } });
          listed.splice(
            listed.findIndex((item) => item.name === name),
            1,
          );
          writeList();
          return { state: result.disposed === 'disposed' ? 'deactivated' : 'dispose_failed', errors: result.errors };
        },
        callHandler(plugin, handler, input) {
          if (!known.has(plugin)) return Promise.reject(coded('unknown_plugin', `plugin ${plugin} is not loaded`));
          return core().callHandler(plugin, handler, input ?? null);
        },
        async callRoute(plugin, request) {
          if (!known.has(plugin)) return errorAnswer(coded('unknown_plugin', `plugin ${plugin} is not loaded`));
          const query =
            request.query && Object.keys(request.query).length > 0 ? `?${new URLSearchParams(request.query)}` : '';
          const answer = await call(request.method, `/plugins/${plugin}${request.path}${query}`, {
            headers: { ...lowerHeaders(request.headers ?? {}), authorization: `Bearer ${token}` },
            body: request.body ?? undefined,
          });
          const body = answer.text === '' ? null : JSON.parse(answer.text);
          if (body?.error) {
            const message = String(body.error.message ?? '').replace(`plugin ${plugin}: `, '');
            return {
              status: answer.status,
              headers: {},
              body: { error: { code: body.error.code, message, details: body.error.details ?? null } },
            };
          }
          const headers = Object.fromEntries(
            Object.entries(answer.headers).filter(([key]) => !PLATFORM_HEADERS.has(key)),
          );
          return { status: answer.status, headers, body };
        },
        deliverWebhook: (plugin, name, { headers = {}, body = '' }) =>
          host().webhooks.deliver(plugin, name, {
            headers: lowerHeaders(headers),
            body: typeof body === 'string' ? Buffer.from(body) : body,
          }),
        emitExternal: (name, payload) => host().events.emit('core', name, payload ?? null),
        runJob: (plugin, id) => host().jobs.runJob(plugin, id),
        async audit() {
          await settleBreaker();
          const found = await kernel.audit.list({ limit: 500 });
          return conformanceAuditView(Array.isArray(found) ? found : found.entries);
        },
        emitted: () =>
          host()
            .events.emitted()
            .map((item) => ({ source: item.source, name: item.name, payload: item.payload })),
        setSetting: (plugin, key, value) => host().setSetting(plugin, key, value),
        setSecret: (plugin, key, value) => host().setSecret(plugin, key, value),
        state(name) {
          try {
            const row = kernel.loader.states().find((item) => item.name === name);
            if (row === undefined) return 'absent';
            if (row.breaker?.state === 'open') return 'deactivated';
            return row.state ?? 'absent';
          } catch {
            return 'absent';
          }
        },
        async close() {
          const closeTimer = createPhaseTimer();
          try {
            await closeTimer.time('close', async () => {
              await kernel?.shutdown('done');
              // Wait for pools to release the slot database before cleanup hooks drop it.
              await waitFor(
                async () => {
                  try {
                    const handle = await openSlot();
                    try {
                      const found = await handle.call('query', {
                        connection: {
                          runtime_url: process.env.PG_TEST_URL,
                          owner_url: process.env.PG_TEST_URL,
                          pooled: false,
                          tls_mode: 'plain-local',
                          local: true,
                        },
                        role: 'owner',
                        sql: `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
                        params: [slot],
                        mode: 'one',
                      });
                      const n = Number(found.rows?.[0]?.n ?? 0);
                      if (n > 0) {
                        await handle
                          .call('query', {
                            connection: {
                              runtime_url: process.env.PG_TEST_URL,
                              owner_url: process.env.PG_TEST_URL,
                              pooled: false,
                              tls_mode: 'plain-local',
                              local: true,
                            },
                            role: 'owner',
                            sql: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
                            params: [slot],
                            mode: 'all',
                          })
                          .catch(() => undefined);
                        return false;
                      }
                      return true;
                    } finally {
                      await handle.close().catch(() => {});
                    }
                  } catch {
                    return true;
                  }
                },
                { timeout: 3000, interval: 10, description: `pools ended on ${slot}` },
              ).catch(() => undefined);
              for (const fn of [...hooks].reverse()) {
                try {
                  await fn();
                } catch {
                  /* cleanup best-effort */
                }
              }
            });
          } catch {
            /* shutdown best-effort */
          } finally {
            closeTimer.flush();
            releaseEmitGuard();
          }
        },
      };
    },
  };
}
