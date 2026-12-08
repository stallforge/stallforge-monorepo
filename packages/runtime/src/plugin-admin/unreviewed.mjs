// The unreviewed-plugin setting as the admin sees it: status, and a write that audits and stops running unreviewed plugins when it turns off.
import { LoaderError } from '../loader/result.mjs';

export function createUnreviewedAdmin({ loader, gate, store, audit }) {
  const core = loader.core;
  async function view() {
    const status = await gate.status();
    const plugins = core.list().filter((plugin) => plugin.trust === 'unreviewed');
    return {
      ...status,
      installed: plugins.map((plugin) => plugin.name),
      running: plugins.filter((plugin) => plugin.state === 'active').map((plugin) => plugin.name),
    };
  }
  return {
    status: view,
    async set({ enabled, confirm }, actor, requestId) {
      if (enabled === true && confirm !== true) {
        throw new LoaderError('bad_input', 'turning on unreviewed plugins needs confirm set to true');
      }
      await store.transaction((tx) => gate.write(tx, { enabled, actor, requestId }));
      await audit.recordNow({
        actor,
        action: 'plugin.unreviewed_setting',
        target: 'core:plugins.allow_unreviewed',
        outcome: 'success',
        details: { enabled },
      });
      const stopped = enabled ? [] : await core.enforceUnreviewedGate({ actor });
      return { ...(await view()), stopped };
    },
  };
}
