// Detach keeps the folder and data; attach brings a detached plugin back.
import { addPluginListEntry, readPluginList, updatePluginList } from '../loader/list.mjs';
import { InstallError } from './install.mjs';

/**
 * @param {{
 *   installs: any,
 *   activation: any,
 *   loader: any,
 *   store: any,
 *   audit: any,
 *   paths: { plugins: string, pluginList: string },
 *   unreviewedGate?: any,
 *   imageDir?: string | null,
 *   clock?: () => Date,
 * }} deps
 */
export function createDetachManager(deps) {
  const { installs, activation, loader, store, audit, paths, unreviewedGate = null, imageDir = null } = deps;

  function officialNames() {
    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    const names = new Set();
    for (const entry of listed.entries) {
      if (entry.trust === 'official' || entry.source === 'image') names.add(entry.name);
    }
    return names;
  }

  async function detach({ name, actor, requestId }) {
    const row = await installs.current(name);
    if (!row) {
      if (officialNames().has(name)) {
        throw new InstallError(
          'conflict',
          'official_name',
          `plugin ${name} is an official name and cannot be detached`,
        );
      }
      throw new InstallError('not_found', 'not_installed', `plugin ${name} is not installed from a registry`);
    }

    const core = loader?.core ?? loader;
    try {
      await core.checkDisable(name, { replacement: null });
    } catch (error) {
      const dependents = error?.details?.dependents;
      if (Array.isArray(dependents) && dependents.length > 0) {
        throw new InstallError(
          'conflict',
          'has_dependents',
          `plugin ${name} cannot be detached while ${dependents.join(', ')} depend on it`,
          { dependents },
        );
      }
      throw error;
    }

    await activation.deactivate(name, { actor, remove: true });
    await store.transaction((tx) => installs.markDetached(tx, name, row.version));
    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.detach',
      target: `plugin:${name}`,
      outcome: 'success',
      details: { plugin: name, version: row.version, dir: row.dir },
      requestId,
    });
    return { plugin: name, version: row.version, detached: true, dir: row.dir };
  }

  async function attach({ name, confirm, actor, requestId }) {
    const row = await installs.latest(name);
    if (!row) {
      throw new InstallError('not_found', 'not_installed', `plugin ${name} is not installed from a registry`);
    }
    if (!row.detached_at) {
      throw new InstallError('conflict', 'already_installed', `plugin ${name} is already attached`);
    }

    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    if (listed.entries.some((entry) => entry.name === name)) {
      throw new InstallError('conflict', 'already_installed', `plugin ${name} is already in the plugin list`);
    }

    const trust = row.reviewed ? 'reviewed' : 'unreviewed';
    if (trust === 'unreviewed') {
      if (!unreviewedGate) {
        throw new InstallError(
          'conflict',
          'unreviewed_setting_off',
          'unreviewed plugins are not available on this instance',
        );
      }
      const status = await unreviewedGate.status();
      if (!status.available) {
        const code =
          status.reason === 'node_too_old'
            ? 'unreviewed_node_too_old'
            : status.reason === 'setting_off'
              ? 'unreviewed_setting_off'
              : `unreviewed_${status.reason ?? 'setting_off'}`;
        throw new InstallError('conflict', code, status.reason ?? 'unreviewed plugins are refused', { ...status });
      }
      if (confirm?.unreviewed !== true) {
        throw new InstallError(
          'bad_input',
          'unreviewed_confirmation_missing',
          'attaching an unreviewed plugin needs confirm.unreviewed set to true',
        );
      }
    }

    addPluginListEntry(paths.pluginList, {
      name,
      dir: row.dir,
      enabled: true,
      trust,
    });

    try {
      await activation.activate(name, { actor });
    } catch (error) {
      updatePluginList(paths.pluginList, name, null);
      throw new InstallError(
        'conflict',
        'activation_failed',
        error instanceof Error ? error.message : 'activation failed',
        { cause: error?.details ?? null },
      );
    }

    await store.transaction((tx) => installs.clearDetached(tx, name, row.version));
    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.attach',
      target: `plugin:${name}`,
      outcome: 'success',
      details: { plugin: name, version: row.version, dir: row.dir },
      requestId,
    });
    return { plugin: name, version: row.version, attached: true, state: 'active' };
  }

  return Object.freeze({ detach, attach });
}
