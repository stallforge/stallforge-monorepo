// The host adapter over the real kernel (the same contract the testkit adapter implements). Loading is boot-time only, so each
// `load` copies the plugin folder into an image folder, writes the registry entry the build tool would write, lists it as official
// (approved implicitly because it sits in the image folder) and restarts the kernel. Adapter-level mappings, all deliberate:
//  - a manifest with no usable name cannot be listed: the loader's own readManifest produces the refusal;
//  - loading a name twice cannot happen through a list file: the adapter answers `conflict`;
//  - the administrator comes from the headless variables and the adapter signs in for a bearer token;
//  - route calls use real HTTP (node:http, because fetch refuses a body on GET); platform headers are removed from the answer
//    because the contract answer carries only what the plugin set; the error envelope is cut to code, message, details; the prefix
//    "plugin <name>: " that the kernel puts in front of a plugin route error message is removed;
//  - an unknown plugin is answered `unknown_plugin` here; audit rows are read through conformanceAuditView;
//  - webhook delivery, jobs and external events go straight to the host areas of the loader (their HTTP route has its own tests).
// Module state of plugins loaded earlier resets at every restart.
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

export function createKernelAdapter() {
  return {
    name: 'kernel',
    async create({ limits } = {}) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conformance-'));
      const dataDir = path.join(root, 'data');
      const imageDir = path.join(root, 'image');
      fs.mkdirSync(path.join(dataDir, 'plugins'), { recursive: true });
      fs.mkdirSync(imageDir, { recursive: true });
      const email = 'admin@example.test';
      const password = `pw-${crypto.randomBytes(12).toString('hex')}`;
      const env = {
        [envName('ADMIN_EMAIL')]: email,
        [envName('ADMIN_PASSWORD')]: password,
        [envName('MASTER_KEY')]: `k1:${crypto.randomBytes(32).toString('base64')}`,
      };
      const listFile = path.join(dataDir, 'plugins.json');
      const listed = [];
      const known = new Set();
      let kernel = null;
      let token = null;
      const writeList = () => fs.writeFileSync(listFile, JSON.stringify(listed));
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
      const boot = async () => {
        writeList();
        kernel = await createKernel({
          env,
          dataDir,
          imageDir,
          port: 0,
          host: '127.0.0.1',
          dormancy: 'off',
          write: () => {},
          createLoader: (context) =>
            createKernelLoader(context, {
              network: { allowLoopback: true },
              ...(limits && Object.keys(limits).length > 0 ? { limits } : {}),
            }),
        });
        await kernel.start();
        const answer = await call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
        if (answer.status !== 200) throw new Error(`the adapter could not sign in (${answer.status}): ${answer.text}`);
        token = JSON.parse(answer.text).token;
      };
      const restart = async () => {
        if (kernel !== null) await kernel.shutdown('restart');
        kernel = null;
        await boot();
      };
      const core = () => kernel.loader.core;
      const host = () => kernel.loader.host;
      // Breaker opening schedules deactivation; wait until the registry catches up before reading audit.
      const settleBreaker = async () => {
        for (let i = 0; i < 100; i += 1) {
          await new Promise((resolve) => setImmediate(resolve));
          const pending = kernel.loader
            .states()
            .filter((row) => row.breaker?.state === 'open' && row.state === 'active');
          if (pending.length === 0) return;
        }
      };
      await boot();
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
          if (known.has(name))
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
            // Breaker opening schedules deactivation; report deactivated as soon as the guard is open so
            // conformance does not race the awaited dispose.
            const row = kernel.loader.states().find((item) => item.name === name);
            if (row === undefined) return 'absent';
            if (row.breaker?.state === 'open') return 'deactivated';
            return row.state ?? 'absent';
          } catch {
            return 'absent';
          }
        },
        async close() {
          try {
            await kernel?.shutdown('done');
          } finally {
            fs.rmSync(root, { recursive: true, force: true });
          }
        },
      };
    },
  };
}
