// Turns the server answer into what the sidebar draws. The server already dropped what the member may not use; this
// module only orders, labels and marks entries whose page this admin build does not have.
export type NavItem = {
  id: string;
  plugin: string | null;
  kind: string;
  title_key: string;
  icon: string;
  order: number;
  route: string;
  permission: string;
};
export type NavAnswer = { version: number; groups: readonly { id: string; items: readonly unknown[] }[] };
export const GROUP_ORDER = ['home', 'sell', 'configure', 'platform'] as const;
export type GroupId = (typeof GROUP_ORDER)[number];
export type NavEntry = NavItem & { available: boolean };
export type NavGroup = { id: GroupId; titleKey: string; items: readonly NavEntry[] };

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
function readItem(value: unknown): NavItem | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!text(v.id) || !text(v.title_key) || !text(v.route) || !v.route.startsWith('/') || typeof v.order !== 'number')
    return null;
  return {
    id: v.id,
    plugin: typeof v.plugin === 'string' ? v.plugin : null,
    kind: typeof v.kind === 'string' ? v.kind : 'core',
    title_key: v.title_key,
    icon: typeof v.icon === 'string' ? v.icon : 'circle',
    order: v.order,
    route: v.route,
    permission: typeof v.permission === 'string' ? v.permission : '',
  };
}

/**
 * @param hasPage answers whether this admin build has a page for a route (the registry plus the core route table).
 * An entry with no page stays in the list, disabled, so a newer plugin never breaks the menu.
 */
const GROUP_TITLE: Record<GroupId, string> = {
  home: 'nav.group.home',
  sell: 'nav.group.sell',
  configure: 'nav.group.configure',
  platform: 'nav.group.platform',
};
function groupTitleKey(id: GroupId): string {
  return GROUP_TITLE[id];
}

export function buildNav(answer: NavAnswer, hasPage: (route: string) => boolean): NavGroup[] {
  const byId = new Map(answer.groups.map((group) => [group.id, group.items]));
  const groups: NavGroup[] = [];
  for (const id of GROUP_ORDER) {
    const items = (byId.get(id) ?? [])
      .map(readItem)
      .filter((item): item is NavItem => item !== null)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map((item) => ({ ...item, available: hasPage(item.route) }));
    if (items.length > 0) groups.push({ id, titleKey: groupTitleKey(id), items });
  }
  return groups; // a group id the server sends that is not in GROUP_ORDER is not drawn: the order is fixed by this admin
}

/** The first entry the member can open: the target of the "back to ..." link on the forbidden and not-found pages. */
export function firstAllowed(groups: readonly NavGroup[]): NavEntry | null {
  for (const group of groups) for (const item of group.items) if (item.available) return item;
  return null;
}
