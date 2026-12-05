// Load and unload a plugin folder against a host. The manifest is validated and the sdk range is checked
// before any plugin code is imported.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import pkg from '../package.json' with { type: 'json' };
import { buildFacade } from './facade.mjs';
import { DISPOSE_TIMEOUT_MS } from './host-fake.mjs';
import { createLoopbackTransport } from './transport-loopback.mjs';

export const SDK_VERSION = pkg.version;
let importCounter = 0;

const refused = (errors, code = 'manifest_invalid') => ({ state: 'refused', plugin: null, errors, code });

// Second layer behind the manifest rule (which already forbids parent segments and absolute paths): returns
// the refusal text when the entry resolves outside the plugin folder, otherwise null.
export function checkEntryPath(dir, entry) {
  const base = path.resolve(dir);
  const relative = path.relative(base, path.resolve(base, entry));
  const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return outside ? 'entry escapes the plugin folder' : null;
}

export async function loadPlugin({ dir, host, transport = createLoopbackTransport(host) }) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8');
  } catch (error) {
    return refused([`plugin.json unreadable: ${error.message}`]);
  }
  const check = validateManifestText(text);
  if (!check.ok) return refused(check.errors);
  const manifest = check.manifest;
  if (!sdkSatisfies(manifest.sdk, SDK_VERSION))
    return refused([explainRange(manifest.sdk, SDK_VERSION)], 'sdk_range_not_supported');
  if (host.isAttached(manifest.name)) return refused([`plugin ${manifest.name} is already loaded`], 'conflict');
  try {
    host.claimSlots(manifest);
  } catch (error) {
    return refused([error.message], error.code);
  }

  let mod = null;
  let handlers = {};
  if (manifest.entry !== undefined) {
    const escaped = checkEntryPath(dir, manifest.entry);
    if (escaped) {
      host.detachPlugin(manifest.name);
      return refused([escaped]);
    }
    const entryPath = path.resolve(dir, manifest.entry);
    try {
      // A new query string gives a new module instance, so a new version never runs old code.
      importCounter += 1;
      mod = await import(`${pathToFileURL(entryPath).href}?load=${importCounter}`);
    } catch (error) {
      host.detachPlugin(manifest.name);
      return refused([`entry failed to import: ${error.message}`]);
    }
    if (typeof mod.default?.activate !== 'function') {
      host.detachPlugin(manifest.name);
      return refused(['entry has no default export with an activate function']);
    }
    handlers = mod.handlers ?? {};
    const named = [
      ...manifest.routes.map((r) => ['routes', r.handler]),
      ...manifest.webhooks.map((w) => ['webhooks', w.handler]),
      ...manifest.jobs.map((j) => ['jobs', j.handler]),
    ];
    for (const [where, name] of named) {
      if (typeof handlers[name] !== 'function') {
        host.detachPlugin(manifest.name);
        return refused([`handler "${name}" named in ${where} is not exported by the entry`]);
      }
    }
  }

  const sdk = buildFacade({
    manifest,
    transport,
    onDenied: (denial) => host.recordDenial({ plugin: manifest.name, ...denial }),
  });
  const ctx = Object.freeze({ sdk, plugin: Object.freeze({ name: manifest.name, version: manifest.version }) });
  host.attachPlugin({ manifest, handlers, ctx });
  if (mod) {
    try {
      await mod.default.activate(ctx);
    } catch (error) {
      host.detachPlugin(manifest.name);
      return refused([`activate failed: ${error?.message ?? error?.code ?? 'error'}`], 'handler_failed');
    }
  }
  return { state: 'active', plugin: { name: manifest.name, manifest, module: mod, ctx, sdk }, errors: [], code: null };
}

// Calls dispose and waits for it. A dispose that does not finish in time is cut off with dispose_timeout.
export async function unloadPlugin(loaded, host, { timeoutMs = DISPOSE_TIMEOUT_MS } = {}) {
  const mod = loaded.plugin.module;
  const errors = [];
  if (typeof mod?.default?.dispose === 'function') {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Object.assign(new Error('dispose did not finish in time'), { code: 'dispose_timeout' })),
        timeoutMs,
      );
    });
    const disposing = Promise.resolve().then(() => mod.default.dispose());
    disposing.catch(() => {});
    try {
      await Promise.race([disposing, timeout]);
    } catch (error) {
      errors.push(
        error.code === 'dispose_timeout' ? 'dispose_timeout' : `dispose failed: ${error?.message ?? 'error'}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  host.detachPlugin(loaded.plugin.name);
  return { state: errors.length > 0 ? 'dispose_failed' : 'disposed', errors };
}
