// The host adapter over the fake host and the testkit loader. It is the reference for every other adapter.
import { createHost } from '../host-fake.mjs';
import { loadPlugin, unloadPlugin } from '../loader.mjs';
import { checkNetworkOption } from '../network-option.mjs';
import { createLoopbackTransport } from '../transport-loopback.mjs';

export function createTestkitAdapter() {
  return {
    name: 'testkit',
    async create({ limits = {}, numberSeries = [], network } = {}) {
      checkNetworkOption(network);
      const host = createHost({ limits, numberSeries, ...network });
      const transport = createLoopbackTransport(host);
      const loaded = new Map();
      return {
        host,
        async load(dir) {
          // Core plugin sources may split handlers across sibling modules; the published
          // bundle is still one file. Relative imports stay refused for production loads.
          const result = await loadPlugin({ dir, host, transport, allowRelative: true });
          if (result.state === 'active') loaded.set(result.plugin.name, result);
          return { name: result.plugin?.name ?? null, state: result.state, code: result.code, errors: result.errors };
        },
        async unload(name) {
          const entry = loaded.get(name);
          if (!entry) return { state: 'absent', errors: [`plugin ${name} is not loaded`] };
          loaded.delete(name);
          return unloadPlugin(entry, host);
        },
        callHandler: (plugin, handler, input) => host.callHandler(plugin, handler, input),
        callRoute: (plugin, request) => host.callRoute(plugin, request),
        deliverWebhook: (plugin, name, request) => host.deliverWebhook(plugin, name, request),
        emitExternal: (name, payload) => host.emitExternal(name, payload),
        runJob: (plugin, id) => host.runJob(plugin, id),
        audit: () =>
          host.audit.map((e) => ({ plugin: e.plugin, action: e.action, outcome: e.outcome, details: e.details })),
        emitted: () => host.emitted.map((e) => ({ source: e.source, name: e.name, payload: e.payload })),
        setSetting: (plugin, key, value) => host.setSetting(plugin, key, value),
        setSecret: (plugin, key, value) => host.setSecret(plugin, key, value),
        state: (name) => host.state(name),
        async close() {
          for (const entry of loaded.values()) await unloadPlugin(entry, host).catch(() => {});
          loaded.clear();
        },
      };
    },
  };
}
