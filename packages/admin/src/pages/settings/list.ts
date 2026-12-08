// The list of settings groups for the sub-navigation: filtering, ordering and the count line.
export type GroupEntry = {
  owner: string;
  title: string;
  source: 'core' | 'schema' | 'declared';
  attention?: boolean;
  changedAt?: string | null;
  error?: string | null;
};
export type ListFilter = { query: string; status: 'all' | 'attention'; locale?: string };

/** Platform settings stay first; among the rest, groups that need attention come first, then alphabetical. */
export function buildList(entries: readonly GroupEntry[], filter: ListFilter): GroupEntry[] {
  const collator = new Intl.Collator(filter.locale ?? 'en', { sensitivity: 'base', numeric: true });
  const q = filter.query.trim();
  const match = (e: GroupEntry) =>
    q === '' ||
    collator.compare(e.title.slice(0, q.length), q) === 0 ||
    e.title.split(/[\s\-_.]+/).some((w) => w.length >= q.length && collator.compare(w.slice(0, q.length), q) === 0) ||
    collator.compare(e.owner.slice(0, q.length), q) === 0;
  return entries
    .filter((e) => (filter.status === 'attention' ? e.attention === true : true) && match(e))
    .sort(
      (a, b) =>
        Number(b.source === 'core') - Number(a.source === 'core') ||
        Number(b.attention === true) - Number(a.attention === true) ||
        collator.compare(a.title, b.title) ||
        a.owner.localeCompare(b.owner),
    );
}

export const countParams = (n: number) => ({ count: n });

/** Entries for the palette: one "Settings for X" per group, only for a member who may read settings. */
export function paletteEntries(entries: readonly GroupEntry[], canRead: boolean, label: (title: string) => string) {
  return canRead
    ? entries
        .filter((e) => e.source !== 'core' && e.error == null)
        .map((e) => ({
          id: `settings.${e.owner}`,
          kind: 'page' as const,
          label: label(e.title),
          route: `/platform/settings/${encodeURIComponent(e.owner)}`,
        }))
    : [];
}

/** Reads the list route answer; an entry of the wrong shape is dropped, not thrown on. */
export function readGroups(body: unknown, title: (key: string, owner: string) => string): GroupEntry[] {
  const groups = typeof body === 'object' && body !== null ? (body as { groups?: unknown }).groups : undefined;
  if (!Array.isArray(groups)) return [];
  const out: GroupEntry[] = [];
  for (const g of groups) {
    if (typeof g !== 'object' || g === null) continue;
    const o = g as Record<string, unknown>;
    if (typeof o.owner !== 'string' || o.owner === '') continue;
    const source = o.source === 'core' || o.source === 'declared' ? o.source : o.source === 'schema' ? 'schema' : null;
    if (source === null) continue;
    out.push({
      owner: o.owner,
      title: title(typeof o.title_key === 'string' ? o.title_key : '', o.owner),
      source,
      ...(typeof o.attention === 'boolean' ? { attention: o.attention } : {}),
      ...(typeof o.changed_at === 'string' || o.changed_at === null
        ? { changedAt: o.changed_at as string | null }
        : {}),
      ...(typeof o.error === 'string' ? { error: o.error } : {}),
    });
  }
  return out;
}
