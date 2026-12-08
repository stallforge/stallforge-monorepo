// Builds the flat plugin directory from verified registry indexes, with compatibility and filters.
import { explainRange, parseVersion, sdkSatisfies } from '#contracts/manifest/sdk-range';

/**
 * @param {{
 *   registries: Array<{ id: string, kind: string, enabled: boolean, state: any }>,
 *   indexes: Map<string, { plugins?: any[] }>,
 *   sdkVersion: string,
 *   installed?: Map<string, { version: string, replaceable?: boolean }>,
 *   now?: Date,
 *   search?: string,
 *   type?: string,
 *   limit?: number,
 * }} input
 */
export function buildDirectory({
  registries,
  indexes,
  sdkVersion,
  installed = new Map(),
  now = new Date(),
  search = '',
  type = undefined,
  limit = 200,
}) {
  const needle = String(search ?? '')
    .trim()
    .slice(0, 100)
    .toLowerCase();
  const typeFilter = typeof type === 'string' && type.length > 0 ? type : null;
  const cap = Math.min(Math.max(Number.isInteger(limit) ? limit : 200, 1), 200);
  /** @type {any[]} */
  const entries = [];

  for (const registry of registries) {
    if (!registry.enabled) continue;
    const state = registry.state;
    if (state?.status !== 'ok') continue;
    if (state.expires_at && Date.parse(state.expires_at) <= now.getTime()) continue;
    const index = indexes.get(registry.id);
    if (!index || !Array.isArray(index.plugins)) continue;
    for (const plugin of index.plugins) {
      if (typeFilter && plugin.type !== typeFilter) continue;
      if (needle) {
        const hay = `${plugin.name ?? ''} ${plugin.summary ?? ''}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      let compat;
      try {
        compat = sdkSatisfies(plugin.sdk, sdkVersion)
          ? { ok: true }
          : { ok: false, reason: 'sdk_range_not_supported', detail: explainRange(plugin.sdk, sdkVersion) };
      } catch {
        compat = {
          ok: false,
          reason: 'sdk_range_not_supported',
          detail: explainRange(String(plugin.sdk), sdkVersion),
        };
      }
      const listed = installed.get(plugin.name);
      entries.push({
        name: plugin.name,
        version: plugin.version,
        summary: plugin.summary,
        type: plugin.type,
        license: plugin.license,
        reviewed: plugin.reviewed === true,
        registry_id: registry.id,
        registry_kind: registry.kind,
        capabilities: plugin.capabilities ?? [],
        network_domains: plugin.network_domains ?? [],
        payment_origins: plugin.payment_origins ?? { script: [], frame: [], connect: [] },
        compat,
        installed: listed?.replaceable === false ? null : listed ? { version: listed.version } : null,
      });
    }
  }

  entries.sort((a, b) => {
    const byName = String(a.name).localeCompare(String(b.name));
    if (byName !== 0) return byName;
    return compareSemverDesc(a.version, b.version);
  });

  return {
    entries: entries.slice(0, cap),
    registries: registries.map((registry) => ({
      id: registry.id,
      kind: registry.kind,
      enabled: registry.enabled,
      state: publicState(registry.state, now),
    })),
  };
}

/** @param {any} state @param {Date} now */
export function publicState(state, now = new Date()) {
  if (!state) {
    return { status: 'never', reason: null, index_version: null, fetched_at: null, expires_at: null };
  }
  const base = {
    status: state.status,
    reason: state.reason ?? null,
    index_version: state.index_version ?? (state.highest_version > 0 ? Number(state.highest_version) : null),
    fetched_at: state.fetched_at ?? null,
    expires_at: state.expires_at ?? null,
  };
  if (state.status === 'ok' && state.expires_at && Date.parse(state.expires_at) <= now.getTime()) {
    return { ...base, note: 'stale' };
  }
  return base;
}

/** @param {string} a @param {string} b */
function compareSemverDesc(a, b) {
  try {
    const left = parseVersion(a);
    const right = parseVersion(b);
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
  } catch {
    return String(b).localeCompare(String(a));
  }
}
