// A real kernel over real HTTP with plugins placed in the image folder (official trust, so they are approved implicitly).

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRun } from '../../../../scripts/lib/test-resources.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { boot, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

export const PROBE_CAPABILITIES = [
  'data:own',
  'settings:read',
  'crypto:use',
  'audit:write',
  'events:emit',
  'events:subscribe',
  'jobs:register',
  'network:fetch',
  'i18n:read',
];
export const probeManifest = (extra = {}) => ({
  type: 'example',
  capabilities: PROBE_CAPABILITIES,
  features: ['probe.demo'],
  network: { domains: ['127.0.0.1'] },
  settings: [
    { key: 'api_secret', type: 'secret', label: 'API secret' },
    { key: 'mode', type: 'enum', label: 'Mode', values: ['test', 'live'], default: 'test' },
  ],
  tables: [
    {
      name: 'payments',
      columns: [
        { name: 'order_id', type: 'text' },
        { name: 'event_id', type: 'text', nullable: true },
        { name: 'status', type: 'text' },
        { name: 'amount', type: 'money' },
      ],
      unique: [['event_id']],
      indexes: [{ columns: ['order_id'] }],
    },
  ],
  events: { emits: ['payment.status_changed', 'ping'], subscribes: ['ping'] },
  webhooks: [
    { name: 'inbound', handler: 'receive' },
    { name: 'broken', handler: 'brokenHook' },
  ],
  jobs: [{ id: 'tick', handler: 'tick', every_ms: 60000 }],
  policies: [{ resource: 'probe', operations: ['write'] }],
  routes: [{ method: 'POST', path: '/echo', handler: 'echo', policy: 'probe:write' }],
  ...extra,
});

export const PROBE_SOURCE = `
export const handlers = {
  insert: async (input, ctx) => ctx.sdk.data.insert(input),
  get: async (input, ctx) => ctx.sdk.data.get(input),
  list: async (input, ctx) => ctx.sdk.data.list(input),
  batch: async (input, ctx) => ctx.sdk.data.batch(input),
  setting: async (input, ctx) => ctx.sdk.settings.get(input.key),
  sign: async (input, ctx) => ctx.sdk.crypto.hmac(input),
  record: async (input, ctx) => ctx.sdk.audit.record(input),
  emit: async (input, ctx) => ctx.sdk.events.emit(input.name, input.payload),
  call: async (input, ctx) => ctx.sdk.network.fetch(input.url, input.init),
  say: async (input, ctx) => ctx.sdk.i18n.translate(input.key, input.options),
  echo: async (request) => ({ status: 200, body: { got: request.body } }),
  receive: async (input) => ({ status: 200, body_text: JSON.stringify({ headers: input.headers, text: input.body_text, b64: input.body_base64 }) }),
  brokenHook: async () => ({ status: 'x' }),
  tick: async () => ({ ticked: true }),
  onPing: async (payload, ctx) => {
    (globalThis.__pings ??= []).push(payload);
    if (payload && payload.again) await ctx.sdk.events.emit('ping', { again: true });
    return null;
  },
};
export default {
  async activate(ctx) { await ctx.sdk.events.on('ping', 'onPing'); },
  async dispose() {},
};
`;

/** Writes the plugins into an image folder and the plugin list into a fresh data folder, then boots a kernel on a free port. */
export async function bootWorld(
  t,
  plugins,
  { env = {}, network = { allowLoopback: true }, adapter = {}, dir, imageDir, ...rest } = {},
) {
  for (const key of ['__pings', '__envelopes', '__order', '__sink']) delete globalThis[key];
  const run = createRun({ name: 'host-world' });
  const removeSignals = run.installSignalHandlers();
  /** @type {string | undefined} */
  let dataDir = dir;
  /** @type {string | undefined} */
  let image = imageDir;
  if (dataDir === undefined) {
    run.register({
      kind: 'tempdir',
      id: 'data',
      name: `${run.namePrefix}data`,
      cleanup: () => {
        if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
      },
    });
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), run.namePrefix));
  }
  if (image === undefined) {
    run.register({
      kind: 'tempdir',
      id: 'image',
      name: `${run.namePrefix}image`,
      cleanup: () => {
        if (image) fs.rmSync(image, { recursive: true, force: true });
      },
    });
    image = fs.mkdtempSync(path.join(os.tmpdir(), `${run.namePrefix}img-`));
  }
  fs.mkdirSync(path.join(dataDir, 'plugins'), { recursive: true });
  const list = plugins.map((plugin) => {
    writePlugin(image, plugin.name, { manifest: plugin.manifest, source: plugin.source });
    return {
      name: plugin.name,
      dir: path.join(image, plugin.name),
      enabled: true,
      trust: plugin.trust ?? 'official',
    };
  });
  fs.writeFileSync(path.join(dataDir, 'plugins.json'), JSON.stringify(list));
  // Cleanup must be registered before boot so a failed start still removes temp folders.
  t.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
    removeSignals();
  });
  // The data folder already holds the plugin list, so first-install key generation does not run; tests supply a master key.
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  /** @type {{ stop: () => Promise<void> } | null} */
  let h = null;
  run.register({
    kind: 'kernel',
    id: 'kernel',
    name: `${run.namePrefix}kernel`,
    cleanup: () => h?.stop(),
  });
  h = await boot(t, {
    dir: dataDir,
    env: { ...variable('MASTER_KEY', masterKey), ...env },
    imageDir: image,
    createLoader: (context) => createKernelLoader(context, { network, ...adapter }),
    ...rest,
  });
  return { ...h, run };
}
