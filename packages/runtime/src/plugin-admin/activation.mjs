// Operator-facing activation. In swap mode the plugin pipeline runs inside the gated window and the application is
// rebuilt; in restart mode the plugin list is edited and the answer says a restart is needed.
import { LoaderError } from '../loader/result.mjs';

export function createActivation({ loader, swap, stage, mode = 'swap' }) {
  const core = loader.core;
  function checkStage(name) {
    if (stage.current() !== 'setup') return;
    const manifest = core.manifestOf(name);
    if (manifest === null) throw new LoaderError('not_found', `plugin ${name} is not installed`);
    if (manifest.type !== 'database') {
      throw new LoaderError(
        'precondition_failed',
        'before an administrator exists only database plugins can be managed',
      );
    }
  }
  const report = (name, extra) => {
    const status = core.status();
    return { plugin: name, restart_recommended: status.restartRecommended, reasons: status.reasons, ...extra };
  };

  async function activate(name, { actor }) {
    checkStage(name);
    if (mode === 'restart') {
      const queued = await core.requestEnable(name, { actor });
      return report(name, {
        activation: 'restart',
        state: core.get(name)?.state ?? null,
        restart_required: queued.restart_required,
      });
    }
    const result = await swap.replace({
      prepare: async () => {
        const view = await loader.activate(name, { actor });
        if (view.state !== 'active') {
          throw new LoaderError(
            'precondition_failed',
            `plugin ${name} is ${view.state} (${view.reason ?? 'no reason given'}); no application swap was made`,
            { state: view.state, reason: view.reason, message: view.message },
          );
        }
        return view;
      },
      compensate: () =>
        loader.deactivate(name, {
          actor,
          reason: 'operator',
          message:
            'was switched off because the new application could not be built; it is still enabled in the plugin list',
        }),
    });
    return report(name, { activation: 'swap', state: 'active', generation: result.generation, routes: result.routes });
  }

  async function deactivate(name, { actor, remove = false } = {}) {
    checkStage(name);
    if (mode === 'restart') {
      await core.requestDisable(name, { actor, remove });
      return report(name, { activation: 'restart', state: core.get(name)?.state ?? null, restart_required: true });
    }
    const result = await swap.replace({
      state: { exclude: [name] },
      prepare: () => core.checkDisable(name, { replacement: null }),
      afterSwap: () => core.requestDisable(name, { actor, remove }),
    });
    if (result.after?.ok === false)
      throw new Error(
        `plugin ${name} was left out of the new application but its shutdown failed: ${result.after.error}`,
      );
    return report(name, {
      activation: 'swap',
      state: core.get(name)?.state ?? null,
      generation: result.generation,
      routes: result.routes,
    });
  }

  /**
   * One application swap that deactivates the old version, points the list at a new folder, and activates.
   * On failure, restore() runs and the previous version is reactivated.
   * The new app must include the plugin (no exclude): prepare activates the new folder first.
   */
  async function replace(name, { actor, switchTo, restore }) {
    checkStage(name);
    if (mode === 'restart') {
      throw new LoaderError(
        'precondition_failed',
        'upgrades need the application swap; this instance runs in restart mode',
      );
    }
    const result = await swap.replace({
      prepare: async () => {
        // Same-name replacement: dependents stay bound to the name; exclusive-slot checks do not apply.
        await loader.deactivate(name, {
          actor,
          reason: 'operator',
          message: 'replaced by a new version',
        });
        let switched = false;
        try {
          await Promise.resolve(switchTo());
          switched = true;
          const view = await loader.activate(name, { actor });
          if (view.state !== 'active') {
            await Promise.resolve(restore());
            switched = false;
            await loader.activate(name, { actor }).catch(() => undefined);
            throw new LoaderError(
              'precondition_failed',
              `plugin ${name} is ${view.state} (${view.reason ?? 'no reason given'}); the old version was restored`,
              { state: view.state, reason: view.reason, message: view.message },
            );
          }
          return view;
        } catch (error) {
          if (switched) {
            await Promise.resolve(restore()).catch(() => undefined);
            await loader.activate(name, { actor }).catch(() => undefined);
          }
          throw error;
        }
      },
      compensate: async () => {
        await Promise.resolve(restore());
        await loader.activate(name, { actor });
      },
    });
    return report(name, {
      activation: 'swap',
      state: 'active',
      generation: result.generation,
      routes: result.routes,
    });
  }

  return Object.freeze({ activate, deactivate, replace });
}
