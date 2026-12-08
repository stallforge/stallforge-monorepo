// The plugin loader. createLoader joins the boot pipeline and the lifecycle operations.
import { createPluginBoot } from './boot.mjs';
import { createLifecycle } from './lifecycle.mjs';

export { PluginCallError } from './instance.mjs';
export { TRUST_VALUES } from './list.mjs';
export { capabilitiesHash } from './registry.mjs';
export { BootAbortError, LoaderError, LoadRefusal, REASONS } from './result.mjs';

export function createLoader(options) {
  const core = createPluginBoot(options);
  const lifecycle = createLifecycle(core, options);
  return Object.freeze({
    loadAll: core.loadAll,
    routes: core.routes,
    callHandler: core.call,
    list: () => core.summary().plugins,
    get: (name) => {
      const record = core.known.get(name);
      return record === undefined ? null : core.view(record);
    },
    summary: core.summary,
    declaredCapabilities: (name) => [...(core.known.get(name)?.manifest?.capabilities ?? [])],
    manifestOf: (name) => core.known.get(name)?.manifest ?? null,
    bundleOf: (name) => {
      const record = core.known.get(name);
      return record === undefined || record.bundle == null
        ? null
        : { dir: record.entry.dir, file: record.bundle.file, sha256: record.bundle.sha256 };
    },
    settled: core.instances.settled,
    registry: core.registry,
    guard: core.guard,
    limits: core.limits,
    unreviewedGate: core.unreviewedGate,
    instances: core.instances,
    recordDenied: core.instances.recordDenied,
    ...lifecycle,
  });
}
