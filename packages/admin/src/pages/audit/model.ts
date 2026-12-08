export type AuditFilters = { actor: string; action: string; target: string; from: string; to: string };
export type FilterError = 'range_inverted' | 'bad_date' | 'too_long';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateFilters(f: AuditFilters): FilterError[] {
  const errors: FilterError[] = [];
  for (const v of [f.from, f.to])
    if (v !== '' && (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))) errors.push('bad_date');
  if (errors.length === 0 && f.from !== '' && f.to !== '' && f.from > f.to) errors.push('range_inverted');
  for (const v of [f.actor, f.action, f.target]) if (v.length > 200) errors.push('too_long');
  return [...new Set(errors)];
}

/** Returns null when the filters are invalid, so the caller cannot send a request by mistake. */
export function buildAuditQuery(f: AuditFilters, cursor: string | null, limit = 100): string | null {
  if (validateFilters(f).length > 0) return null;
  const q = new URLSearchParams({ limit: String(Math.min(limit, 100)) });
  if (f.actor) q.set('actor_id', f.actor.trim());
  if (f.action) q.set('action_prefix', f.action.trim());
  if (f.target) q.set('target_prefix', f.target.trim());
  if (f.from) q.set('from', `${f.from}T00:00:00.000Z`);
  if (f.to) q.set('to', `${f.to}T23:59:59.999Z`);
  if (cursor) q.set('before', cursor);
  return `/api/audit?${q}`;
}

export const CUT = 500;
export function cutValue(value: string, expanded: boolean): { text: string; cut: boolean } {
  return expanded || value.length <= CUT ? { text: value, cut: false } : { text: value.slice(0, CUT), cut: true };
}

/** Before and after rows come only from fields the record carries in details; nothing is fetched to enrich them. */
export function beforeAfterRows(details: unknown): { field: string; before: string | null; after: string | null }[] {
  if (typeof details !== 'object' || details === null) return [];
  const d = details as { before?: Record<string, unknown>; after?: Record<string, unknown> };
  const keys = [...new Set([...Object.keys(d.before ?? {}), ...Object.keys(d.after ?? {})])].sort();
  const show = (v: unknown) => (v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v));
  return keys.map((field) => ({ field, before: show(d.before?.[field]), after: show(d.after?.[field]) }));
}
