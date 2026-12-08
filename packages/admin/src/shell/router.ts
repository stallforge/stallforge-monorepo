// A small history-API router. The window is injected so tests need no browser. Nothing here imports a page: the route
// table says which permission a path needs, and the shell loads the page only after the gate says yes.
export type RouteDef = { id: string; pattern: string; permission?: string; titleKey: string };
export type Query = Record<string, string | string[]>;
export type Match = { id: string; params: Record<string, string>; query: Query };
export type Resolved =
  | { kind: 'page'; route: RouteDef; match: Match }
  | { kind: 'forbidden'; route: RouteDef; permission: string }
  | { kind: 'not-found' };

export const MAX_QUERY_PAIRS = 50;

/** Splits "/a/b?x=1#h" into a clean path and the query string. */
function split(input: string): { path: string; search: string } {
  const noHash = input.split('#', 1)[0] ?? '';
  const at = noHash.indexOf('?');
  return at === -1 ? { path: noHash, search: '' } : { path: noHash.slice(0, at), search: noHash.slice(at + 1) };
}

export function parseQuery(search: string): Query {
  const query: Query = Object.create(null);
  let pairs = 0;
  for (const part of search.split('&')) {
    if (part === '') continue;
    if (pairs >= MAX_QUERY_PAIRS) break;
    pairs += 1;
    const eq = part.indexOf('=');
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent((eq === -1 ? part : part.slice(0, eq)).replaceAll('+', ' '));
      value = eq === -1 ? '' : decodeURIComponent(part.slice(eq + 1).replaceAll('+', ' '));
    } catch {
      continue; // a pair with broken escaping is skipped, the rest still counts
    }
    const had = query[key];
    if (had === undefined) query[key] = value;
    else query[key] = Array.isArray(had) ? [...had, value] : [had, value]; // only a repeated key becomes an array
  }
  return query;
}

/** Returns the decoded segments, or null for a path this router never matches. */
function segments(path: string): string[] | null {
  if (!path.startsWith('/')) return null;
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (trimmed === '/') return [];
  const raw = trimmed.slice(1).split('/');
  const out: string[] = [];
  for (const piece of raw) {
    if (piece === '' || /%2f|%5c/i.test(piece)) return null; // empty segment or an encoded slash or backslash
    let decoded: string;
    try {
      decoded = decodeURIComponent(piece); // decoded exactly once
    } catch {
      return null;
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    )
      return null;
    out.push(decoded);
  }
  return out;
}

export function matchRoute(table: readonly RouteDef[], input: string): Match | null {
  const { path, search } = split(input);
  const parts = segments(path);
  if (parts === null) return null;
  // A static route wins over a parameter route that would also match.
  const ranked = [...table].sort((a, b) => score(b.pattern) - score(a.pattern));
  for (const route of ranked) {
    const want = route.pattern === '/' ? [] : route.pattern.slice(1).split('/');
    if (want.length !== parts.length) continue;
    const params: Record<string, string> = Object.create(null);
    let ok = true;
    for (let i = 0; i < want.length; i += 1) {
      const w = want[i] ?? '';
      const part = parts[i] ?? '';
      if (w.startsWith(':')) params[w.slice(1)] = part;
      else if (w !== part) {
        ok = false;
        break;
      }
    }
    if (ok) return { id: route.id, params, query: parseQuery(search) };
  }
  return null;
}
const score = (pattern: string) => pattern.split('/').filter((p) => p !== '' && !p.startsWith(':')).length;

export function resolve(table: readonly RouteDef[], can: (permission: string) => boolean, input: string): Resolved {
  const match = matchRoute(table, input);
  if (match === null) return { kind: 'not-found' };
  const route = table.find((r) => r.id === match.id);
  if (route === undefined) return { kind: 'not-found' };
  if (route.permission !== undefined && !can(route.permission))
    return { kind: 'forbidden', route, permission: route.permission };
  return { kind: 'page', route, match };
}

/** "/admin/" and "/admin" and "admin" all mean the same base; the default is "/admin". Returns no trailing slash. */
export function normalizeBase(base: string | undefined): string {
  const cleaned = `/${(base ?? '/admin')
    .split('/')
    .filter((p) => p !== '' && p !== '.' && p !== '..')
    .join('/')}`;
  return cleaned === '/' ? '' : cleaned;
}
export function stripBase(base: string, pathname: string): string | null {
  if (base === '') return pathname;
  if (pathname === base) return '/';
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : null;
}

export function buildHref(
  base: string,
  table: readonly RouteDef[],
  id: string,
  params: Record<string, string> = {},
  query: Record<string, string | readonly string[]> = {},
): string {
  const route = table.find((r) => r.id === id);
  if (route === undefined) throw new Error(`Unknown route id: ${id}`);
  const path =
    route.pattern === '/'
      ? '/'
      : route.pattern
          .split('/')
          .map((p) => {
            if (!p.startsWith(':')) return p;
            const value = params[p.slice(1)];
            if (value === undefined || value === '') throw new Error(`Missing route parameter: ${p.slice(1)}`);
            return encodeURIComponent(value);
          })
          .join('/');
  const pairs = Object.entries(query).flatMap(([k, v]) =>
    (typeof v === 'string' ? [v] : v).map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(x)}`),
  );
  return `${base}${path === '/' && base !== '' ? '/' : path}${pairs.length > 0 ? `?${pairs.join('&')}` : ''}`;
}

export type WindowLike = {
  location: { pathname: string; search: string };
  history: {
    pushState(state: unknown, title: string, url: string): void;
    replaceState(state: unknown, title: string, url: string): void;
  };
  addEventListener(
    type: 'popstate' | 'beforeunload',
    listener: (event: { preventDefault(): void; returnValue?: string }) => void,
  ): void;
  removeEventListener(
    type: 'popstate' | 'beforeunload',
    listener: (event: { preventDefault(): void; returnValue?: string }) => void,
  ): void;
};

export type RouterOptions = {
  win: WindowLike;
  base: string;
  table: readonly RouteDef[];
  can: (permission: string) => boolean;
  /** Shows the leave-without-saving dialog. Resolves true to leave. */
  confirmLeave: () => Promise<boolean>;
};

export function createRouter(options: RouterOptions) {
  const { win, base, table, can } = options;
  const listeners = new Set<(r: Resolved) => void>();
  let dirty: (() => boolean) | null = null;
  const unload = (event: { preventDefault(): void; returnValue?: string }) => {
    if (dirty?.() === true) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  const read = (): Resolved => {
    const inner = stripBase(base, win.location.pathname);
    return inner === null ? { kind: 'not-found' } : resolve(table, can, `${inner}${win.location.search}`);
  };
  let current = read();
  const publish = () => {
    current = read();
    for (const l of listeners) l(current);
  };
  let popping = false;
  win.addEventListener('popstate', () => {
    // Back and forward cannot be cancelled in the browser, so a dirty page is asked after the fact and the entry restored.
    if (dirty?.() === true && !popping) {
      popping = true;
      const target = `${win.location.pathname}${win.location.search}`;
      void options.confirmLeave().then((leave) => {
        popping = false;
        if (leave) publish();
        else win.history.pushState(null, '', target); // staying: the pop is undone as far as the address bar goes
      });
      return;
    }
    publish();
  });
  async function navigate(to: string, mode: 'push' | 'replace' = 'push'): Promise<boolean> {
    if (dirty?.() === true && !(await options.confirmLeave())) return false;
    win.history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', to);
    publish();
    return true;
  }
  return {
    get current() {
      return current;
    },
    base,
    /** The path inside the base, for marking the active sidebar entry. */
    get path() {
      return stripBase(base, win.location.pathname) ?? '';
    },
    href: (id: string, params?: Record<string, string>, query?: Record<string, string | readonly string[]>) =>
      buildHref(base, table, id, params, query),
    subscribe(listener: (r: Resolved) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Takes a full address (base included). True when the navigation happened. */
    navigate,
    /** Takes a path inside the base, such as "/platform/plugins". */
    to: (inner: string, mode: 'push' | 'replace' = 'push') =>
      navigate(`${base}${inner === '/' && base !== '' ? '/' : inner}`, mode),
    /** A page registers while it has unsaved changes and passes null when it unmounts. */
    setDirty(check: (() => boolean) | null) {
      if (check !== null && dirty === null) win.addEventListener('beforeunload', unload);
      if (check === null && dirty !== null) win.removeEventListener('beforeunload', unload);
      dirty = check;
    },
  };
}
