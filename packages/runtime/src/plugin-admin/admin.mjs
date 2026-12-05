// What the plugin routes call: the plugin list with breaker state, the capability list an operator is asked to confirm,
// approval, and reactivation of a plugin the breaker or an operator switched off.
import { ApprovalError, createApprovalService, describeApproval } from './approval.mjs';

export function createPluginAdmin({ loader, guard, store, audit, stage }) {
  const core = loader.core;
  const service = createApprovalService({
    store,
    audit,
    registry: core.registry,
    manifests: async () =>
      core
        .list()
        .map((plugin) => core.manifestOf(plugin.name))
        .filter((manifest) => manifest !== null),
    locate: async (name) => core.bundleOf(name),
  });
  const inSetup = () => stage.current() === 'setup';

  function known(name) {
    const manifest = core.manifestOf(name);
    if (manifest === null) throw new ApprovalError('not_found', `plugin ${name} is not installed`);
    if (inSetup() && manifest.type !== 'database')
      throw new ApprovalError(
        'precondition_failed',
        'before an administrator exists only database plugins can be managed',
      );
    return manifest;
  }

  return {
    async list() {
      const status = core.status();
      const plugins = core
        .list()
        .filter((plugin) => !inSetup() || plugin.type === 'database')
        .map((plugin) => ({ ...plugin, breaker: guard.snapshot(plugin.name) }));
      return { plugins, restart_recommended: status.restartRecommended, reasons: status.reasons };
    },
    async describe(name) {
      const manifest = known(name);
      const view = core.get(name);
      const described = describeApproval(manifest);
      const approval = await core.registry.approvalFor(name, manifest.version, described.capabilities_hash);
      return {
        ...described,
        state: view.state,
        trust: view.trust,
        approved: approval !== null,
        suite_passed: approval?.suite_passed === 1,
      };
    },
    async approve(name, confirm, actor, requestId) {
      const manifest = known(name);
      if (manifest.type === 'database' && core.get(name).trust !== 'official')
        throw new ApprovalError('precondition_failed', `the database plugin ${name} must have trust official`);
      return service.approve({ manifest, confirm, actor, requestId, approvedBy: actor.id ?? actor.type });
    },
    async reactivate(name, actor) {
      known(name);
      return loader.reactivate(name, { actor });
    },
  };
}
