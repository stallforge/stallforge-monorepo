export type SourceRef = { route: string; query?: Record<string, unknown> };
export type FetchPlan = { id: string; method: 'GET'; url: string };
export type PlanResult = { plans: FetchPlan[]; errors: { id: string; code: 'route' | 'query' | 'too_many' }[] };

const BLOCKED = new Set(['__proto__', 'constructor', 'prototype']);

/** Dotted path into a plain value. Own properties only, array indexes only on arrays, and the three prototype names refused. */
export function pick(value: unknown, path: string): unknown {
  if (typeof path !== 'string' || path === '' || path.length > 200) return undefined;
  let current: unknown = value;
  for (const segment of path.split('.')) {
    if (segment === '' || BLOCKED.has(segment)) return undefined;
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]{0,5})$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else if (typeof current === 'object' && current !== null && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

// Admin API routes and plugin routes are the only prefixes a tree may name.
const PREFIXES = ['/api/', '/plugins/'];
const ROUTE = /^\/[A-Za-z0-9._~/:-]+$/;

export function isDeclaredRoute(route: unknown): route is string {
  if (typeof route !== 'string' || route.length > 300 || !ROUTE.test(route)) return false;
  if (!PREFIXES.some((p) => route.startsWith(p))) return false;
  return !route.includes('//') && !route.split('/').some((s) => s === '..' || s === '.');
}

/** Fills `:name` segments from route parameters. A missing parameter fails the whole plan for that source. */
export function fillRoute(route: string, params: Readonly<Record<string, string>>): string | null {
  let missing = false;
  const out = route.replace(/:([A-Za-z][A-Za-z0-9_]{0,31})/g, (_m, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (typeof value !== 'string' || value === '') missing = true;
    return encodeURIComponent(value ?? '');
  });
  return missing ? null : out;
}

/** Query values are constants or `{ param: name }` from the page route, nothing else. */
export function buildQuery(
  query: Record<string, unknown> | undefined,
  params: Readonly<Record<string, string>>,
): string | null {
  const search = new URLSearchParams();
  for (const [key, raw] of Object.entries(query ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(key)) return null;
    let value: unknown = raw;
    if (typeof raw === 'object' && raw !== null) {
      const keys = Object.keys(raw);
      const name = (raw as { param?: unknown }).param;
      if (keys.length !== 1 || keys[0] !== 'param' || typeof name !== 'string' || !Object.hasOwn(params, name)) {
        return null;
      }
      value = params[name];
    }
    if (typeof value === 'number' || typeof value === 'boolean') value = String(value);
    if (typeof value !== 'string' || value.length > 200) return null;
    search.set(key, value);
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

export function planFetches(
  sources: ReadonlyMap<string, SourceRef>,
  params: Readonly<Record<string, string>>,
  max: number,
): PlanResult {
  const plans: FetchPlan[] = [];
  const errors: PlanResult['errors'] = [];
  for (const [id, source] of sources) {
    if (plans.length >= max) {
      errors.push({ id, code: 'too_many' });
      continue;
    }
    if (!isDeclaredRoute(source.route)) {
      errors.push({ id, code: 'route' });
      continue;
    }
    const path = fillRoute(source.route, params);
    const query = buildQuery(source.query, params);
    if (path === null || query === null) {
      errors.push({ id, code: query === null ? 'query' : 'route' });
      continue;
    }
    plans.push({ id, method: 'GET', url: `${path}${query}` });
  }
  return { plans, errors };
}

export type Fetcher = (
  url: string,
  init: { method: 'GET'; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export type SourceState = { status: 'ready'; data: unknown } | { status: 'error'; code: number | 'network' };

/** All plans run in parallel under one abort controller; one failure never changes another source. */
export async function runFetches(
  plans: readonly FetchPlan[],
  fetcher: Fetcher,
  signal: AbortSignal,
): Promise<Map<string, SourceState>> {
  const settled = await Promise.all(
    plans.map(async (plan): Promise<[string, SourceState]> => {
      try {
        const res = await fetcher(plan.url, { method: 'GET', signal });
        return [plan.id, res.ok ? { status: 'ready', data: await res.json() } : { status: 'error', code: res.status }];
      } catch {
        return [plan.id, { status: 'error', code: 'network' }];
      }
    }),
  );
  return new Map(settled);
}
