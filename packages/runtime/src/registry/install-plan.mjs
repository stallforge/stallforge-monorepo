// Pure install plan: compatibility, dependency order, and confirm lists over a verified directory.
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';

const MAX_DEPTH = 5;
const MAX_STEPS = 10;

function parseVersion(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new TypeError(`not a semver: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverDesc(a, b) {
  try {
    const left = parseVersion(a);
    const right = parseVersion(b);
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
  } catch {
    return String(b).localeCompare(String(a));
  }
}

function blocked(code, message) {
  return { ok: false, steps: [], blocked: { code, message } };
}

/**
 * @param {{
 *   directory: { plugins?: any[], revoked?: any[] } | null,
 *   installed: Map<string, { version: string, trust?: string }> | Record<string, { version: string, trust?: string }>,
 *   target: { name: string, version: string, registry_id: string },
 *   sdkVersion: string,
 *   registryId?: string,
 * }} input
 */
export function buildInstallPlan({ directory, installed, target, sdkVersion }) {
  const index = directory;
  if (!index || !Array.isArray(index.plugins)) {
    return blocked('registry_unavailable', 'that registry has no verified index');
  }
  const installedMap =
    installed instanceof Map
      ? installed
      : new Map(Object.entries(installed ?? {}).map(([name, value]) => [name, value]));

  const revoked = new Set(
    (index.revoked ?? []).map((item) => (typeof item === 'string' ? item : `${item?.name}@${item?.version}`)),
  );

  const byNameVersion = new Map(index.plugins.map((plugin) => [`${plugin.name}@${plugin.version}`, plugin]));
  const targetEntry = byNameVersion.get(`${target.name}@${target.version}`);
  if (!targetEntry) {
    return blocked('dependency_missing', `plugin ${target.name}@${target.version} is not in that registry index`);
  }

  if (revoked.has(`${target.name}@${target.version}`)) {
    return blocked('revoked', `plugin ${target.name}@${target.version} is revoked in the signed index`);
  }

  try {
    if (!sdkSatisfies(targetEntry.sdk, sdkVersion)) {
      return blocked('incompatible_sdk', explainRange(targetEntry.sdk, sdkVersion));
    }
  } catch {
    return blocked('incompatible_sdk', explainRange(String(targetEntry.sdk), sdkVersion));
  }

  /** @type {Array<{ name: string, version: string, registry_id: string, reviewed: boolean, capabilities: string[], network_domains: string[], dependency_of: string | null, entry: any }>} */
  const steps = [];
  /** @type {Set<string>} */
  const visiting = new Set();
  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Array<{ name: string, range: string, state: string, version?: string, reviewed?: boolean, capabilities?: string[], network_domains?: string[] }>} */
  const dependencyModel = [];

  function newestCompatible(name, range) {
    const candidates = index.plugins
      .filter((plugin) => plugin.name === name && !revoked.has(`${plugin.name}@${plugin.version}`))
      .filter((plugin) => {
        try {
          return sdkSatisfies(range, plugin.version);
        } catch {
          return false;
        }
      })
      .sort((a, b) => compareSemverDesc(a.version, b.version));
    return candidates[0] ?? null;
  }

  function walk(entry, dependencyOf, depth) {
    if (depth > MAX_DEPTH) {
      throw Object.assign(new Error('dependency tree is deeper than 5'), { code: 'dependency_missing' });
    }
    if (visiting.has(entry.name)) {
      throw Object.assign(new Error(`dependency cycle involving ${entry.name}`), { code: 'dependency_cycle' });
    }
    if (visited.has(entry.name)) return;
    visiting.add(entry.name);

    for (const dep of entry.dependencies ?? []) {
      const depName = dep.plugin ?? dep.name;
      const range = dep.range ?? dep.version;
      const listed = installedMap.get(depName);
      if (listed) {
        let ok = false;
        try {
          ok = sdkSatisfies(range, listed.version);
        } catch {
          ok = false;
        }
        if (!ok) {
          throw Object.assign(new Error(`installed ${depName}@${listed.version} does not satisfy ${range}`), {
            code: 'dependency_range',
          });
        }
        dependencyModel.push({
          name: depName,
          range,
          state: 'installed',
          version: listed.version,
        });
        continue;
      }
      const pick = newestCompatible(depName, range);
      if (!pick) {
        throw Object.assign(new Error(`no version of ${depName} in this registry satisfies ${range}`), {
          code: 'dependency_missing',
        });
      }
      try {
        if (!sdkSatisfies(pick.sdk, sdkVersion)) {
          throw Object.assign(new Error(explainRange(pick.sdk, sdkVersion)), { code: 'incompatible_sdk' });
        }
      } catch (error) {
        if (error?.code) throw error;
        throw Object.assign(new Error(explainRange(String(pick.sdk), sdkVersion)), { code: 'incompatible_sdk' });
      }
      dependencyModel.push({
        name: depName,
        range,
        state: 'will_install',
        version: pick.version,
        reviewed: pick.reviewed === true,
        capabilities: [...(pick.capabilities ?? [])],
        network_domains: [...(pick.network_domains ?? [])],
      });
      walk(pick, entry.name, depth + 1);
      if (!steps.some((step) => step.name === pick.name && step.version === pick.version)) {
        steps.push({
          name: pick.name,
          version: pick.version,
          registry_id: target.registry_id,
          reviewed: pick.reviewed === true,
          capabilities: [...(pick.capabilities ?? [])],
          network_domains: [...(pick.network_domains ?? [])],
          dependency_of: entry.name,
          entry: pick,
        });
      }
    }

    if (dependencyOf === null) {
      steps.push({
        name: entry.name,
        version: entry.version,
        registry_id: target.registry_id,
        reviewed: entry.reviewed === true,
        capabilities: [...(entry.capabilities ?? [])],
        network_domains: [...(entry.network_domains ?? [])],
        dependency_of: null,
        entry,
      });
    }
    visiting.delete(entry.name);
    visited.add(entry.name);
  }

  try {
    walk(targetEntry, null, 0);
  } catch (error) {
    const code = error?.code ?? 'dependency_missing';
    return blocked(code, error instanceof Error ? error.message : String(error));
  }

  if (steps.length > MAX_STEPS) {
    return blocked('dependency_missing', 'the install would need more than 10 plugins');
  }

  return {
    ok: true,
    steps: steps.map(({ entry: _entry, ...step }) => step),
    entries: steps.map((step) => step.entry),
    dependencies: dependencyModel,
    target: targetEntry,
  };
}
