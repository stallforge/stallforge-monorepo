// Pages register themselves: one `register.ts` per folder under pages/. The registry only collects them, so a later
// page adds a file and never edits this one. `buildRegistry` is pure so a test can feed it any modules.
import type { ApiClient } from '../lib/api.ts';
import type { Candidate } from '../shell/palette.ts';
import type { RouteDef } from '../shell/router.ts';

/** What a page's palette contribution may use: the api client, the permission test and the two lookups. It runs once after sign-in. */
export type PaletteContext = {
  api: ApiClient;
  can: (permission: string) => boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
  /** For keys read from data (a title key the server sent); covered by one marked lookup. */
  label: (key: string) => string;
  signal: AbortSignal;
};

export type PageEntry<Component = unknown> = {
  id: string;
  route: string;
  permission?: string;
  titleKey: string;
  /** A lazy import. The shell passes nothing; the page receives an abort signal through its props. */
  load: () => Promise<{ default: Component }>;
  /** Optional: extra palette entries this page offers (for example one per plugin that has a settings form). */
  palette?: (context: PaletteContext) => Promise<readonly Candidate[]>;
};
export type Registry<Component = unknown> = {
  entries: readonly PageEntry<Component>[];
  table: readonly RouteDef[];
  has(route: string): boolean;
};

const shape = (route: string) => route.replace(/:[A-Za-z0-9_]+/g, ':'); // /a/:x and /a/:y are the same route

/** A register file exports one entry, or an array when one folder owns several routes. */
export function buildRegistry<Component>(
  modules: Record<string, { default: PageEntry<Component> | readonly PageEntry<Component>[] }>,
): Registry<Component> {
  const ids = new Map<string, string>();
  const shapes = new Map<string, string>();
  const entries: PageEntry<Component>[] = [];
  const flat = Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([file, mod]) =>
      (Array.isArray(mod.default) ? mod.default : [mod.default]).map(
        (entry) => [file, entry as PageEntry<Component>] as const,
      ),
    );
  for (const [file, entry] of flat) {
    if (
      typeof entry?.id !== 'string' ||
      typeof entry.route !== 'string' ||
      !entry.route.startsWith('/') ||
      typeof entry.titleKey !== 'string' ||
      typeof entry.load !== 'function'
    ) {
      throw new Error(`Page registration in ${file} is missing id, route, titleKey or load.`);
    }
    const sameId = ids.get(entry.id);
    if (sameId !== undefined) throw new Error(`Page id "${entry.id}" is registered twice (${sameId} and ${file}).`);
    const sameRoute = shapes.get(shape(entry.route));
    if (sameRoute !== undefined)
      throw new Error(`Route "${entry.route}" is registered twice (${sameRoute} and ${file}).`);
    ids.set(entry.id, file);
    shapes.set(shape(entry.route), file);
    entries.push(entry);
  }
  const table = entries.map(
    (e): RouteDef => ({
      id: e.id,
      pattern: e.route,
      titleKey: e.titleKey,
      ...(e.permission === undefined ? {} : { permission: e.permission }),
    }),
  );
  return {
    entries,
    table,
    // A nav route such as /platform/plugins/new is "available" when some registered pattern matches it.
    has: (route) =>
      entries.some((e) => shape(e.route).split('/').length === route.split('/').length && matches(e.route, route)),
  };
}
function matches(pattern: string, route: string): boolean {
  const a = pattern.split('/');
  const b = route.split('/');
  return a.length === b.length && a.every((part, i) => part.startsWith(':') || part === b[i]);
}
