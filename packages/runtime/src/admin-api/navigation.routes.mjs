// Navigation built from core entries and live plugin manifests, filtered by the caller's grants.
import { createRequire } from 'node:module';
import { guarded } from '../http/admin-support.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { collectContributions } from './nav/contributions.mjs';
import { CORE_NAV, EMPTY_CONTRIBUTIONS, GROUP_ORDER } from './nav/core-nav.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const require = createRequire(import.meta.url);
const EXTENSION_POINTS = require('@stallforge/contracts/extension-points.json');
const POINT_MAP = new Map((EXTENSION_POINTS.points ?? []).map((point) => [point.id, point]));

function viewItem(entry, extras = {}) {
  return {
    id: entry.id,
    plugin: extras.plugin ?? null,
    kind: extras.kind ?? 'core',
    title_key: entry.title_key,
    icon: entry.icon ?? null,
    order: entry.order,
    route: entry.route,
    permission: entry.permission,
    ...(entry.feature ? { feature: entry.feature } : {}),
    ...(extras.screen_id ? { screen_id: extras.screen_id } : {}),
  };
}

async function visibleCore(can) {
  const items = [];
  for (const entry of CORE_NAV) {
    if (entry.permission !== null && entry.permission !== undefined && !(await can(entry.permission))) {
      continue;
    }
    items.push({ ...viewItem(entry), group: entry.group });
  }
  return items;
}

function buildGroups(coreItems, pluginGroups = {}) {
  const buckets = new Map(GROUP_ORDER.map((id) => [id, []]));
  for (const item of coreItems) {
    const { group, ...rest } = item;
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push(rest);
  }
  for (const [group, list] of Object.entries(pluginGroups)) {
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push(...list);
  }
  for (const list of buckets.values()) {
    list.sort((a, b) => a.order - b.order || String(a.id).localeCompare(String(b.id)));
  }
  const groups = [];
  for (const id of GROUP_ORDER) {
    const list = buckets.get(id) ?? [];
    if (id === 'home' || list.length > 0) groups.push({ id, items: list });
  }
  return groups;
}

async function readDisabled(services) {
  if (!services.settings || !services.store) return new Set();
  try {
    const value = await services.settings.get(services.store, {
      owner: 'core',
      key: 'admin.disabled_contributions',
      scope: {},
    });
    if (typeof value !== 'string' || value.trim() === '') return new Set();
    return new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

function emptyContributions() {
  return Object.fromEntries(Object.keys(EMPTY_CONTRIBUTIONS).map((key) => [key, []]));
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/navigation',
      stages: afterSetup,
      policy: { authenticated: true },
      handler: guarded(async (ctx) => {
        const services = get();
        const coreItems = await visibleCore((permission) => ctx.can(permission));
        let pluginGroups = { sell: [], configure: [] };
        let contributions = emptyContributions();

        const api = services.loader?.core ?? services.loader;
        if (api && typeof api.list === 'function') {
          const collected = await collectContributions({
            plugins: api.list(),
            manifestOf: (name) => services.manifestOf?.(name) ?? api.manifestOf?.(name) ?? null,
            can: (permission) => ctx.can(permission),
            hasFeature: (feature) => services.features?.has?.(feature) === true,
            disabled: await readDisabled(services),
            points: POINT_MAP,
            log: services.logger,
          });
          pluginGroups = collected.groups;
          contributions = collected.contributions;
        }

        return {
          body: {
            version: 1,
            groups: buildGroups(coreItems, pluginGroups),
            contributions,
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin navigation routes are not bound to the kernel');
});
