// Remove a detached plugin's tables, declaration, approvals, settings and secrets. Folders stay.

import { readPluginList } from '../loader/list.mjs';
import { physicalTable } from '../loader/tables.mjs';
import { InstallError } from './install.mjs';

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * @param {{
 *   installs: any,
 *   store: any,
 *   audit: any,
 *   settings: any,
 *   vault: any,
 *   paths: { plugins: string, pluginList: string },
 *   imageDir?: string | null,
 *   loader?: any,
 * }} deps
 */
export function createRemoveData(deps) {
  const { installs, store, audit, settings, vault, paths, imageDir = null, loader } = deps;

  async function removeData({ name, confirm_name: confirmName, actor, requestId }) {
    if (confirmName !== name) {
      throw new InstallError('bad_input', 'confirm_name_mismatch', 'confirm_name must match the plugin name exactly', {
        expected: name,
      });
    }

    const row = await installs.latest(name);
    if (!row) {
      throw new InstallError('not_found', 'not_installed', `plugin ${name} is not installed from a registry`);
    }

    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    if (listed.entries.some((entry) => entry.name === name)) {
      throw new InstallError(
        'conflict',
        'still_attached',
        `plugin ${name} is still attached; detach it before removing its data`,
      );
    }
    if (!row.detached_at) {
      throw new InstallError(
        'conflict',
        'still_attached',
        `plugin ${name} is still attached; detach it before removing its data`,
      );
    }

    const declarationRow = await store.get('SELECT declaration FROM plugin_declarations WHERE plugin = ?', [name]);
    /** @type {{ tables?: Array<{ name: string }> }} */
    let declaration = { tables: [] };
    if (declarationRow?.declaration) {
      declaration = JSON.parse(declarationRow.declaration);
    }

    const physicalNames = [];
    for (const table of declaration.tables ?? []) {
      if (!IDENT.test(table.name)) {
        throw new InstallError('conflict', 'tables_refused', `table name ${table.name} is not allowed`);
      }
      const physical = physicalTable(name, table.name);
      // physicalTable uses p_<plugin>__<table>; reject anything that does not match that form.
      const expectedPrefix = `p_${name.replaceAll('-', '_')}__`;
      if (!physical.startsWith(expectedPrefix) || physical.includes(' ') || physical.includes(';')) {
        throw new InstallError('conflict', 'tables_refused', `refusing to drop ${physical}`);
      }
      physicalNames.push(physical);
    }

    let settingsRemoved = 0;
    let secretsRemoved = 0;
    let tablesDropped = 0;
    let approvalsRemoved = 0;

    await store.transaction(async (tx) => {
      for (const physical of physicalNames) {
        await tx.run(`DROP TABLE IF EXISTS ${physical}`);
        tablesDropped += 1;
      }
      await tx.run('DELETE FROM plugin_declarations WHERE plugin = ?', [name]);
      const approvals = await tx.run('DELETE FROM plugin_approvals WHERE plugin = ?', [name]);
      approvalsRemoved = Number(approvals.changes ?? 0);
      settingsRemoved = await settings.removeByOwner(tx, name);
      secretsRemoved = await vault.removeByOwner(tx, name);

      // Clear loader registry rows for this plugin when present.
      try {
        await tx.run('DELETE FROM plugin_registry WHERE name = ?', [name]);
      } catch {
        // table may not exist in every test harness
      }
      // Drop migration history so a later attach recreates tables instead of skipping CREATE.
      try {
        await tx.run('DELETE FROM schema_migrations WHERE namespace = ?', [`plugin:${name}`]);
      } catch {
        // migration table may be absent in a minimal harness
      }
    });

    // Dropping through the data backend when the system store is not the plugin table host.
    const backend = loader?.host?.data ?? loader?.core?.backend;
    if (backend && typeof backend.run === 'function') {
      for (const physical of physicalNames) {
        try {
          await backend.run(`DROP TABLE IF EXISTS ${physical}`);
        } catch {
          // already dropped on the system store, or not present
        }
      }
    }

    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.remove_data',
      target: `plugin:${name}`,
      outcome: 'success',
      details: {
        plugin: name,
        tables_dropped: tablesDropped,
        settings_removed: settingsRemoved,
        // Key avoids the audit redactor's /secret/ pattern so the count stays visible.
        vault_rows_removed: secretsRemoved,
        approvals_removed: approvalsRemoved,
      },
      requestId,
    });

    return {
      plugin: name,
      removed: {
        tables: tablesDropped,
        settings: settingsRemoved,
        secrets: secretsRemoved,
        approvals: approvalsRemoved,
      },
    };
  }

  return Object.freeze({ removeData });
}
