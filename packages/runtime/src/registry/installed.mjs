// Installed plugin list with upgrade hints and restart advice.
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { readPluginList } from '../loader/list.mjs';

function parseVersion(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isGreaterVersion(next, current) {
  const a = parseVersion(next);
  const b = parseVersion(current);
  if (!a || !b) return false;
  const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  return cmp > 0;
}

function compareSemverDesc(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return String(b).localeCompare(String(a));
  return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
}

/**
 * @param {{
 *   installs: any,
 *   loader: any,
 *   registry: any,
 *   paths: { plugins: string, pluginList: string },
 *   sdkVersion: string,
 *   imageDir?: string | null,
 * }} deps
 */
export function createInstalledList(deps) {
  const { installs, loader, registry, paths, sdkVersion, imageDir = null } = deps;

  async function newestUpgrade(row) {
    if (!row.registry_id) return null;
    const index = await registry.indexFor(row.registry_id);
    if (!index) return null;
    const revoked = new Set(
      (index.revoked ?? []).map((item) => (typeof item === 'string' ? item : `${item?.name}@${item?.version}`)),
    );
    const candidates = (index.plugins ?? [])
      .filter((plugin) => plugin.name === row.plugin && !revoked.has(`${plugin.name}@${plugin.version}`))
      .filter((plugin) => {
        try {
          return sdkSatisfies(plugin.sdk, sdkVersion) && isGreaterVersion(plugin.version, row.version);
        } catch {
          return false;
        }
      })
      .sort((a, b) => compareSemverDesc(a.version, b.version));
    const next = candidates[0];
    if (!next) return null;
    let compat;
    try {
      compat = sdkSatisfies(next.sdk, sdkVersion) ? { ok: true } : { ok: false };
    } catch {
      compat = { ok: false };
    }
    return {
      version: next.version,
      registry_id: row.registry_id,
      reviewed: next.reviewed === true,
      compat,
    };
  }

  async function list() {
    const rows = await installs.list();
    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    const listByName = new Map(listed.entries.map((entry) => [entry.name, entry]));
    const api = loader?.core ?? loader;
    const coreStatus =
      typeof loader?.status === 'function'
        ? loader.status()
        : typeof api?.status === 'function'
          ? api.status()
          : { restartRecommended: false, reasons: [] };

    // Prefer one row per plugin: current attached, else latest detached.
    /** @type {Map<string, any>} */
    const byPlugin = new Map();
    for (const row of rows) {
      const existing = byPlugin.get(row.plugin);
      if (!existing) {
        byPlugin.set(row.plugin, row);
        continue;
      }
      if (existing.detached_at && !row.detached_at) {
        byPlugin.set(row.plugin, row);
        continue;
      }
      if (!existing.detached_at && row.detached_at) continue;
      if (String(row.installed_at) > String(existing.installed_at)) byPlugin.set(row.plugin, row);
    }

    const plugins = [];
    for (const row of byPlugin.values()) {
      const view = api?.get?.(row.plugin) ?? null;
      const listEntry = listByName.get(row.plugin);
      const detached = Boolean(row.detached_at) || !listEntry;
      const dependents =
        typeof api?.dependentsOf === 'function'
          ? api.dependentsOf(row.plugin)
          : (loader?.core?.dependentsOf?.(row.plugin) ?? []);
      const runsAs =
        listEntry?.trust === 'unreviewed' || view?.trust === 'unreviewed' || view?.runs_as === 'child'
          ? 'child'
          : 'process';
      const revoked =
        row.revoked_at == null
          ? null
          : {
              critical: row.revoke_critical === 1 || row.revoke_critical === true,
              reason: row.revoke_reason ?? null,
              at: row.revoked_at,
            };
      const upgrade = detached ? null : await newestUpgrade(row);
      const manifest =
        typeof api?.manifestOf === 'function'
          ? api.manifestOf(row.plugin)
          : typeof loader?.manifestOf === 'function'
            ? loader.manifestOf(row.plugin)
            : null;
      const capabilities = [...(manifest?.capabilities ?? view?.capabilities ?? [])];
      const network = manifest?.network?.domains ?? manifest?.network_domains ?? [];
      const payment = manifest?.payment_origins ?? { script: [], frame: [], connect: [] };
      const dependencies = (manifest?.dependencies ?? []).map((dep) => ({
        name: dep.plugin ?? dep.name,
        range: dep.range ?? dep.version,
        state: 'installed',
      }));
      plugins.push({
        name: row.plugin,
        version: row.version,
        source_kind: row.source_kind,
        registry_id: row.registry_id,
        reviewed: row.reviewed === 1 || row.reviewed === true,
        trust: listEntry?.trust ?? (row.reviewed ? 'reviewed' : 'unreviewed'),
        state: view?.state ?? (detached ? 'detached' : null),
        enabled: listEntry?.enabled ?? false,
        detached,
        runs_as: runsAs,
        revoked,
        sdk_ok: view?.sdk_ok !== false,
        reason: view?.reason ?? null,
        required: view?.required === true || manifest?.required === true,
        dependents,
        upgrade,
        capabilities,
        license: manifest?.license ?? null,
        summary: null,
        network_domains: [...network],
        payment_origins: {
          script: [...(payment.script ?? [])],
          frame: [...(payment.frame ?? [])],
          connect: [...(payment.connect ?? [])],
        },
        dependencies,
        installed_at: row.installed_at ?? null,
        installed_by: row.installed_by ?? null,
        repository: manifest?.source?.repository ?? null,
        has_settings: Array.isArray(manifest?.settings) && manifest.settings.length > 0,
      });
    }

    plugins.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const loadsAfterBoot =
      typeof coreStatus.loadsAfterBoot === 'number'
        ? coreStatus.loadsAfterBoot
        : Number(coreStatus.loads ?? 0) > 0 && typeof coreStatus.bootLoads === 'number'
          ? Math.max(0, Number(coreStatus.loads) - Number(coreStatus.bootLoads))
          : 0;
    // Old versions still in memory: in-process loads beyond boot. Child loads never raise this count.
    const oldVersions = Math.max(0, Math.trunc(loadsAfterBoot));

    return {
      plugins,
      restart: {
        recommended: coreStatus.restartRecommended === true,
        reasons: coreStatus.reasons ?? [],
        old_versions: oldVersions,
      },
    };
  }

  return Object.freeze({ list });
}
