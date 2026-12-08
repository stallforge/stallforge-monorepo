// Operations after boot: deactivate with an awaited dispose, reactivate, enable and disable through the plugin list, the
// restart notice and an orderly close.
import { silentLogger } from '../obs/log.mjs';
import { readPluginList, updatePluginList } from './list.mjs';
import { capabilitiesHash } from './registry.mjs';
import { LoaderError, park } from './result.mjs';

export const RESTART_NOTICE_AFTER = 10;

export function createLifecycle(core, { audit, log = silentLogger }) {
  let queue = Promise.resolve();
  let noticed = false;
  // List edits run one after another so two operators cannot interleave a read and a write.
  const serial = (work) => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };
  const listOf = () =>
    readPluginList(core.paths.pluginList, { pluginsDir: core.paths.plugins, imageDir: core.imageDir });

  function status() {
    const after = core.instances.loads() - core.bootLoads();
    const reasons = [
      ...(after >= RESTART_NOTICE_AFTER
        ? [`${after} plugin versions were loaded since start and old code stays in memory`]
        : []),
      ...(core.instances.leaked() ? ['a plugin left timers or handles behind after dispose'] : []),
    ];
    return { loads: core.instances.loads(), loadsAfterBoot: after, restartRecommended: reasons.length > 0, reasons };
  }
  function notice() {
    const current = status();
    if (current.restartRecommended && !noticed) {
      noticed = true;
      log.warn('restart_recommended', { reasons: current.reasons });
    }
    return current;
  }

  /**
   * @param {string} name
   * @param {{ reason?: string, message?: string, actor?: { type: string } }} [opts]
   */
  async function deactivate(name, { reason = 'operator', message, actor = { type: 'system' } } = {}) {
    const record = core.known.get(name);
    if (record === undefined) throw new LoaderError('not_found', `plugin ${name} is not known`);
    const result = await core.instances.detach(name, { reason });
    const at = core.activeOrder.indexOf(name);
    if (at !== -1) core.activeOrder.splice(at, 1);
    await core.settle(record, park(name, 'deactivated', reason, message ?? `was deactivated (${reason})`), actor);
    notice();
    return { plugin: name, disposed: result.state === 'absent' ? 'disposed' : result.state, errors: result.errors };
  }

  async function reactivate(name, { actor = { type: 'system' } } = {}) {
    const record = core.known.get(name);
    if (record === undefined) throw new LoaderError('not_found', `plugin ${name} is not known`);
    if (record.state === 'active') throw new LoaderError('conflict', `plugin ${name} is already active`);
    if (record.state !== 'deactivated' || record.reason === 'disabled' || record.reason === 'not_listed') {
      throw new LoaderError(
        'precondition_failed',
        `plugin ${name} is ${record.state} (${record.reason}); only a plugin switched off by the breaker or an operator can be reactivated`,
      );
    }
    const result = await core.reactivateOne(name);
    await audit.recordNow({
      actor,
      action: 'plugin.reactivate',
      target: `plugin:${name}`,
      outcome: result.state === 'active' ? 'success' : 'failure',
      details: { name, state: result.state },
    });
    notice();
    return core.view(result);
  }

  function requestEnable(name, { actor = { type: 'system' } } = {}) {
    return serial(async () => {
      const found = listOf().entries.find((item) => item.name === name);
      if (found === undefined) throw new LoaderError('not_found', `plugin ${name} is not in the plugin list`);
      if (!found.enabled) updatePluginList(core.paths.pluginList, name, { enabled: true });
      await audit.recordNow({ actor, action: 'plugin.enable', target: `plugin:${name}`, details: { name } });
      return { plugin: name, restart_required: true };
    });
  }

  function activate(name, { actor = { type: 'system' } } = {}) {
    return serial(async () => {
      const found = listOf().entries.find((item) => item.name === name);
      if (found === undefined) throw new LoaderError('not_found', `plugin ${name} is not in the plugin list`);
      const known = core.known.get(name);
      if (known?.state === 'active') throw new LoaderError('conflict', `plugin ${name} is already active`);
      if (found.enabled === false) updatePluginList(core.paths.pluginList, name, { enabled: true });
      const record = await core.reactivateOne(name);
      await audit.recordNow({
        actor,
        action: 'plugin.activate',
        target: `plugin:${name}`,
        outcome: record.state === 'active' ? 'success' : 'failure',
        details: { name, state: record.state },
      });
      notice();
      return core.view(record);
    });
  }

  async function checkDisable(name, { replacement = null } = {}) {
    const record = core.known.get(name);
    if (record === undefined) throw new LoaderError('not_found', `plugin ${name} is not known`);
    const dependents = core.dependentsOf(name);
    if (dependents.length > 0) {
      throw new LoaderError(
        'precondition_failed',
        `plugin ${name} cannot be disabled while ${dependents.join(', ')} depend on it`,
        { dependents },
      );
    }
    const required = record.manifest?.required === true || (await core.registry.get(name))?.required === 1;
    if (required && replacement === null) {
      throw new LoaderError(
        'precondition_failed',
        `plugin ${name} is a required core plugin and cannot be disabled; it can only be replaced through an exclusive slot`,
      );
    }
    if (replacement !== null) await checkReplacement(record, replacement);
    return record;
  }

  async function checkReplacement(record, replacementName) {
    const other = core.known.get(replacementName);
    if (other === undefined || other.manifest === null)
      throw new LoaderError('precondition_failed', `the replacement ${replacementName} is not installed`);
    const key = (claim) => `${claim.slot}|${claim.scope_value ?? '*'}`;
    const exclusive = (manifest) => (manifest?.slots ?? []).filter((claim) => claim.mode === 'exclusive').map(key);
    const mine = new Set(exclusive(record.manifest));
    if (!exclusive(other.manifest).some((item) => mine.has(item)))
      throw new LoaderError(
        'precondition_failed',
        `${replacementName} does not claim an exclusive slot of ${record.name}`,
      );
    const approval = await core.registry.approvalFor(
      other.name,
      other.manifest.version,
      capabilitiesHash(other.manifest),
    );
    if (approval === null || approval.suite_passed !== 1)
      throw new LoaderError(
        'precondition_failed',
        `${replacementName} has no recorded pass of the slot contract suite`,
      );
  }

  function requestDisable(name, { actor = { type: 'system' }, remove = false, replacement = null } = {}) {
    return serial(async () => {
      const verb = remove ? 'removed' : 'disabled';
      await checkDisable(name, { replacement });
      await deactivate(name, {
        reason: replacement === null ? 'operator' : 'replaced',
        actor,
        message: replacement === null ? `was ${verb} by an operator` : `was replaced by ${replacement}`,
      });
      updatePluginList(core.paths.pluginList, name, remove ? null : { enabled: false });
      await audit.recordNow({
        actor,
        action: remove ? 'plugin.remove' : 'plugin.disable',
        target: `plugin:${name}`,
        details: { name, replacement },
      });
      return { plugin: name, restart_required: replacement !== null };
    });
  }

  /** Orderly shutdown: dispose in reverse activation order, each under its cap. The registry states stay as they are. */
  async function close() {
    for (const name of [...core.activeOrder].reverse()) {
      try {
        await core.instances.detach(name, { reason: 'shutdown' });
      } catch (error) {
        const err = /** @type {{ message?: string }} */ (error);
        log.error('plugin_dispose_failed', { plugin: name, error: String(err?.message ?? error) });
      }
    }
    core.activeOrder.length = 0;
    await core.instances.settled();
  }

  /** Deactivates every active unreviewed plugin when the gate is closed. Returns the names it stopped. */
  async function enforceUnreviewedGate({ actor = { type: 'system' } } = {}) {
    if (core.unreviewedGate === null) return [];
    const status = await core.unreviewedGate.status();
    if (status.available) return [];
    const stopped = [];
    for (const name of [...core.activeOrder]) {
      const record = core.known.get(name);
      if (record?.entry.trust !== 'unreviewed' || record.state !== 'active') continue;
      await deactivate(name, {
        reason: 'operator',
        actor,
        message: 'was switched off because unreviewed plugins are no longer allowed on this instance',
      });
      stopped.push(name);
    }
    return stopped;
  }

  function upgrade(name, { actor = { type: 'system' } } = {}) {
    return serial(async () => {
      let result;
      try {
        result = await core.upgradeOne(name);
      } catch (error) {
        await audit.recordNow({
          actor,
          action: 'plugin.upgrade',
          target: `plugin:${name}`,
          outcome: 'failure',
          details: { name, reason: error?.reason ?? error?.code ?? 'error', message: String(error?.message ?? error) },
        });
        throw error;
      }
      const kept = result?.state === 'kept';
      const view = kept ? result : core.view(result);
      await audit.recordNow({
        actor,
        action: 'plugin.upgrade',
        target: `plugin:${name}`,
        outcome: kept ? 'failure' : 'success',
        details: {
          name,
          state: view.state,
          reason: view.reason ?? null,
          version: view.version ?? result?.manifest?.version ?? null,
        },
      });
      notice();
      return view;
    });
  }

  return {
    deactivate,
    reactivate,
    activate,
    upgrade,
    checkDisable,
    requestEnable,
    requestDisable,
    status,
    close,
    enforceUnreviewedGate,
  };
}
