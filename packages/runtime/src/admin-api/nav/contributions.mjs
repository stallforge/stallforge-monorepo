// Pure collector: turn active plugin manifests into navigation groups and contribution lists.
const NAV_GROUPS = Object.freeze({
  'nav.sell': { group: 'sell', route: (plugin, id) => `/sell/${plugin}/${id}` },
  'nav.configure': { group: 'configure', route: (plugin, id) => `/configure/${plugin}/${id}` },
});

const PAGE_ROUTE = Object.freeze({
  'plugin.pages': (plugin, id) => `/plugins/${plugin}/${id}`,
});

function warnOnce(seen, key, log, message, fields) {
  if (seen.has(key)) return;
  seen.add(key);
  if (log && typeof log.warn === 'function') log.warn(message, fields);
}

function routeFor(attachTo, plugin, id, kind) {
  if (kind === 'module') return `/modules/${plugin}/${id}`;
  if (NAV_GROUPS[attachTo]) return NAV_GROUPS[attachTo].route(plugin, id);
  if (PAGE_ROUTE[attachTo]) return PAGE_ROUTE[attachTo](plugin, id);
  return null;
}

function sortItems(list) {
  list.sort(
    (a, b) =>
      a.order - b.order ||
      String(a.plugin ?? '').localeCompare(String(b.plugin ?? '')) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return list;
}

/**
 * @param {{
 *   plugins: Array<{ name: string, state: string }>,
 *   manifestOf: (name: string) => object | null,
 *   can: (permission: string) => boolean | Promise<boolean>,
 *   hasFeature: (feature: string) => boolean,
 *   disabled: Set<string> | Iterable<string>,
 *   points: Map<string, { id: string, accepts?: string[], group?: string }> | object,
 *   log?: { warn?: Function },
 *   moduleIndex?: { describe: (plugin: string, id: string) => { sha256: string, size: number } | null } | null,
 * }} input
 */
export async function collectContributions({
  plugins,
  manifestOf,
  can,
  hasFeature,
  disabled,
  points,
  log,
  moduleIndex = null,
}) {
  const pointMap =
    points instanceof Map
      ? points
      : new Map((points?.points ?? points ?? []).map?.((point) => [point.id, point]) ?? Object.entries(points ?? {}));
  const blocked = disabled instanceof Set ? disabled : new Set(disabled ?? []);
  const groups = { sell: [], configure: [] };
  const contributions = {
    'home.widgets': [],
    'setup.checklist': [],
    'plugin.pages': [],
    'page.actions': [],
    'row.actions': [],
    'bulk.actions': [],
    'settings.sections': [],
  };
  const warned = new Set();

  for (const plugin of plugins ?? []) {
    if (plugin?.state !== 'active' || typeof plugin.name !== 'string') continue;
    const manifest = manifestOf(plugin.name);
    if (manifest == null) continue;

    const entries = [
      ...(manifest.screens ?? []).map((entry) => ({ ...entry, kind: 'screen', screen_id: entry.id })),
      ...(manifest.admin ?? []).map((entry) => ({ ...entry, kind: 'module' })),
    ];

    for (const entry of entries) {
      const attachTo = entry.attach_to;
      const point = pointMap.get(attachTo);
      if (point === undefined) {
        warnOnce(warned, `${plugin.name}:${attachTo}`, log, 'admin_nav_unknown_attach', {
          plugin: plugin.name,
          attach_to: attachTo,
        });
        continue;
      }
      const accepts = point.accepts ?? [];
      if (accepts.length > 0 && !accepts.includes(entry.kind)) {
        warnOnce(warned, `${plugin.name}:${attachTo}:kind`, log, 'admin_nav_attach_kind', {
          plugin: plugin.name,
          attach_to: attachTo,
          kind: entry.kind,
        });
        continue;
      }
      if (typeof entry.permission !== 'string' || entry.permission === '') {
        warnOnce(warned, `${plugin.name}:${entry.id}:permission`, log, 'admin_nav_missing_permission', {
          plugin: plugin.name,
          id: entry.id,
        });
        continue;
      }
      const contribId = `${plugin.name}/${entry.id}`;
      if (blocked.has(contribId)) continue;
      if (typeof entry.feature === 'string' && entry.feature !== '' && hasFeature(entry.feature) !== true) {
        continue;
      }
      if (!(await can(entry.permission))) continue;

      const order = Number.isInteger(entry.order) ? entry.order : 0;
      /** @type {Record<string, unknown>} */
      const item = {
        id: contribId,
        plugin: plugin.name,
        kind: entry.kind,
        title_key: entry.title_key ?? contribId,
        icon: entry.icon ?? null,
        order,
        permission: entry.permission,
        ...(entry.feature ? { feature: entry.feature } : {}),
        ...(entry.kind === 'screen' ? { screen_id: entry.id } : {}),
      };
      if (entry.kind === 'module' && moduleIndex && typeof moduleIndex.describe === 'function') {
        const described = moduleIndex.describe(plugin.name, entry.id);
        if (described === null) continue;
        item.module = { sha256: described.sha256, size: described.size };
      }
      const route = routeFor(attachTo, plugin.name, entry.id, entry.kind);
      if (route !== null) item.route = route;

      if (attachTo === 'nav.sell') groups.sell.push(item);
      else if (attachTo === 'nav.configure') groups.configure.push(item);
      else if (Object.hasOwn(contributions, attachTo)) contributions[attachTo].push(item);
    }
  }

  sortItems(groups.sell);
  sortItems(groups.configure);
  for (const key of Object.keys(contributions)) sortItems(contributions[key]);
  return { groups, contributions };
}
