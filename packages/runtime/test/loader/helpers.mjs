// @ts-nocheck
// Real SQLite file, real audit writer, real vault, real plugin folders on disk. Modules that later tasks create are
// imported on demand so the first tests do not need them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SDK_VERSION } from '#sdk';
import { createAudit } from '../../src/audit/audit.mjs';
import { derivePaths } from '../../src/config/index.mjs';
import { createPolicies } from '../../src/rbac/policies.mjs';
import { resolveKeyring } from '../../src/secrets/keyring.mjs';
import { createVault } from '../../src/secrets/vault.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const entry = (name, over = {}) => ({ name, dir: name, enabled: true, trust: 'reviewed', ...over });

/** Source of a small plugin bundle. `extra` entries must end with a comma; `activate` and `dispose` are statements. */
export function pluginSource(name, { extra = '', activate = '', dispose = '' } = {}) {
  return [
    `const key = 'probe:${name}';`,
    'globalThis[key] = (globalThis[key] ?? 0) + 1;',
    'globalThis.__order ??= [];',
    'export const handlers = {',
    '  ping: async (input) => ({ pong: input?.n ?? 0 }),',
    "  tryNet: async (input, ctx) => { const net = ctx.sdk['network']; const send = net['fetch']; return send({ url: 'https://example.invalid/' }); },",
    '  greet: async (request) => ({ status: 200, body: { hello: request.params.who, q: request.query?.q ?? null } }),',
    '  peek: async (request) => ({ status: 200, body: { headers: Object.keys(request.headers) } }),',
    "  boom: async () => { throw Object.assign(new Error('nope'), { code: 'conflict' }); },",
    "  crash: async () => { throw new Error('plain failure'); },",
    `  ${extra}`,
    '};',
    'export default {',
    `  async activate(ctx) { globalThis.__order.push('up:${name}'); ${activate} },`,
    `  async dispose() { ${dispose} globalThis.__order.push('down:${name}'); },`,
    '};',
    '',
  ].join('\n');
}

/** Writes plugin.json, the bundle and registry-entry.json the way the build tool lays them out. */
export function writePlugin(root, name, { manifest = {}, source = pluginSource(name), hashed = true } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const full = {
    manifest_version: 0,
    name,
    version: '1.0.0',
    license: 'MIT',
    type: 'example',
    sdk: `^${SDK_VERSION}`,
    entry: 'index.mjs',
    capabilities: [],
    ...manifest,
  };
  const text = `${JSON.stringify(full, null, 2)}\n`;
  const bundle = Buffer.from(source, 'utf8');
  const sha = sha256(bundle);
  const reg = {
    format: 1,
    name,
    version: full.version,
    type: full.type,
    license: full.license,
    sdk: full.sdk,
    capabilities: [...full.capabilities].sort(),
    network_domains: [...(full.network?.domains ?? [])].sort(),
    slots: (full.slots ?? []).map(({ slot, mode }) => ({ slot, mode })),
    bundle: { file: 'index.mjs', sha256: sha, bytes: bundle.length },
    manifest: { file: 'plugin.json', sha256: sha256(Buffer.from(text)), bytes: Buffer.byteLength(text) },
    toolchain: { bundler: 'rolldown', version: '1.3.4', format: 'esm', minify: true },
    source_tag: null,
  };
  fs.writeFileSync(path.join(dir, 'plugin.json'), text);
  fs.writeFileSync(path.join(dir, hashed ? `${sha}.mjs` : 'index.mjs'), bundle);
  fs.writeFileSync(path.join(dir, 'registry-entry.json'), `${JSON.stringify(reg, null, 2)}\n`);
  return { dir, sha, reg, manifest: full, text };
}

export async function makeParts({
  stage = 'system',
  dormancy = 'off',
  env = {},
  image = false,
  loaderOptions = {},
} = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loader-test-'));
  const paths = derivePaths(dataDir);
  fs.mkdirSync(paths.plugins, { recursive: true });
  const imageDir = image ? fs.mkdtempSync(path.join(os.tmpdir(), 'loader-image-')) : null;
  const { store } = await prepareSystemStore({ dataDir });
  const audit = createAudit({ store });
  const keyring = resolveKeyring({
    masterKey: `k1:${crypto.randomBytes(32).toString('base64')}`,
    dataDir,
    firstInstall: false,
  });
  const vault = createVault({ keyring });
  const settings = createSettings({ audit, vault });
  const policies = createPolicies({ audit });
  const state = { stage, calls: [] };
  const parts = {
    dataDir,
    paths,
    imageDir,
    store,
    audit,
    vault,
    settings,
    policies,
    state,
    entries: [],
    loaders: [],
    options: () => ({
      store,
      audit,
      vault,
      settings,
      policies,
      paths,
      env,
      imageDir,
      dormancy,
      getStage: () => state.stage,
      invoke: async (plugin, qualified, args) => {
        state.calls.push({ plugin, qualified, args });
        return null;
      },
      ...loaderOptions,
    }),
    async makeLoader(extra = {}) {
      const { createLoader } = await import('../../src/loader/index.mjs');
      const loader = createLoader({ ...parts.options(), ...extra });
      parts.loaders.push(loader);
      return loader;
    },
    writeList(entries) {
      fs.writeFileSync(paths.pluginList, JSON.stringify(entries));
    },
    /** Writes a plugin folder, records an approval for it (unless approve is false) and appends it to the list (unless listed is false). */
    async install(
      name,
      { manifest = {}, source, hashed = true, approve = true, listed = true, entryOver = {}, root } = {},
    ) {
      const written = writePlugin(root ?? paths.plugins, name, { manifest, source, hashed });
      if (approve) {
        const { createPluginRegistry } = await import('../../src/loader/registry.mjs');
        await store.transaction((tx) =>
          createPluginRegistry({ store, audit }).recordApproval(tx, { manifest: written.manifest, approvedBy: 'test' }),
        );
      }
      if (listed) {
        parts.entries.push(entry(name, entryOver));
        parts.writeList(parts.entries);
      }
      return written;
    },
    async close() {
      for (const loader of parts.loaders) await loader.close();
      await audit.close();
      await store.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
      if (imageDir) fs.rmSync(imageDir, { recursive: true, force: true });
    },
  };
  return parts;
}
