// The page list every browser spec walks. It comes from the page registry, so a new page joins every spec with no edit here.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRegistry, type PageEntry } from '../../src/pages/build-registry.ts';
import { READER_POLICIES, type RuleException } from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pagesDir = join(here, '../../src/pages');

/**
 * States a fixture can produce for a page. `loaded` is always present. A state is listed only when the fixture stack
 * makes it appear on demand (an empty table, a refused request, a role without the permission).
 */
export type PageSample = {
  id: string;
  route: string;
  states: readonly ('loaded' | 'empty' | 'error' | 'forbidden')[];
  /** A concrete route when the registered route has parameters, for example `/plugins/:name`. */
  sample: string;
  /** The permission the page needs, so the read-only account can reach the forbidden state. */
  permission: string | null;
};

/**
 * Rule exceptions. Each entry names one page and one rule and carries a written reason. The browser-config test fails
 * when this list has more than 3 entries or an entry has no reason. An excepted finding stays in the report.
 */
export const RULE_EXCEPTIONS: readonly RuleException[] = [];

/** Sample routes for pages whose registered route has a parameter or needs seeded data. Keyed by page id. */
export const SAMPLE_ROUTES: Readonly<Record<string, string>> = {
  'modules.view': '/modules/admin-module-plugin/hello',
  'core.screens.editor': '/platform/screens/screens-demo.overview',
  'core.roles.edit': '/platform/roles/placeholder',
  'core.settings.group': '/platform/settings/settings-form-demo',
  'screens.view': '/screens/screens-demo/overview',
  'screens.sell': '/sell/screens-demo/overview',
  'screens.plugin': '/plugins/screens-demo/overview',
  'core.plugins.review': '/platform/plugins/review/sample-plugin/1.0.0?registry=official&mode=install',
  'core.plugins.review.upload': '/platform/plugins/review/upload',
  'core.plugins.directory': '/platform/plugins/directory',
  'core.plugins.registries': '/platform/plugins/registries',
};

/**
 * Answers that put a list page in its empty state. The page asks for `path`; the matrix replies with `body`.
 */
export const EMPTY_BODIES: Readonly<Record<string, { path: RegExp; body: unknown }>> = {
  'core.users': { path: /^\/api\/users$/, body: { users: [], next_after: null } },
};

/** Pages that load data after boot, so a failing API shows the load error state. */
const ERROR_CAPABLE = new Set([
  'core.audit',
  'core.jobs',
  'core.health',
  'core.users',
  'core.plugins',
  'core.plugins.directory',
  'core.plugins.registries',
  'core.settings',
  'core.home',
]);

export async function loadRegistryEntries(dir: string = pagesDir): Promise<readonly PageEntry[]> {
  const modules: Record<string, { default: PageEntry }> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name, 'register.ts');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    modules[`./${entry.name}/register.ts`] = (await import(pathToFileURL(file).href)) as { default: PageEntry };
  }
  return buildRegistry(modules).entries;
}

const concrete = (route: string, id: string): string | null => {
  if (!route.includes(':')) return route;
  return SAMPLE_ROUTES[id] ?? null;
};

/** Pure: turns registry entries into samples and lists every page that has no usable sample route. */
export function toSamples(entries: readonly Pick<PageEntry, 'id' | 'route' | 'permission'>[]) {
  const samples: PageSample[] = [];
  const missing: string[] = [];
  for (const entry of entries) {
    const sample = concrete(entry.route, entry.id);
    if (sample === null) {
      missing.push(entry.id);
      continue;
    }
    const states: PageSample['states'][number][] = ['loaded'];
    if (Object.hasOwn(EMPTY_BODIES, entry.id)) states.push('empty');
    if (ERROR_CAPABLE.has(entry.id)) states.push('error');
    const permission = entry.permission ?? null;
    if (permission !== null && !(READER_POLICIES as readonly string[]).includes(permission)) states.push('forbidden');
    samples.push({ id: entry.id, route: entry.route, sample, states, permission });
  }
  return { samples, missing };
}

export async function pageSamples() {
  return toSamples(await loadRegistryEntries());
}

/**
 * The configurations every page is scanned in. They follow the accessibility test matrix: both themes, both densities,
 * forced colors and reduced motion at 1440 by 900.
 */
export const CONFIGS = [
  {
    id: 'light-comfortable',
    scheme: 'light',
    density: 'comfortable',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  { id: 'light-compact', scheme: 'light', density: 'compact', forcedColors: 'none', reducedMotion: 'no-preference' },
  {
    id: 'dark-comfortable',
    scheme: 'dark',
    density: 'comfortable',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  { id: 'dark-compact', scheme: 'dark', density: 'compact', forcedColors: 'none', reducedMotion: 'no-preference' },
  {
    id: 'forced-colors',
    scheme: 'light',
    density: 'comfortable',
    forcedColors: 'active',
    reducedMotion: 'no-preference',
  },
  { id: 'reduced-motion', scheme: 'light', density: 'comfortable', forcedColors: 'none', reducedMotion: 'reduce' },
] as const;
export type Config = (typeof CONFIGS)[number];

/** Extra frame-only runs for the shell page: widths from the matrix, 640 CSS px (1280 at 200 percent zoom) and 320 reflow. */
export const FRAME_VIEWPORTS = [
  { id: 'w360', width: 360, height: 740 },
  { id: 'w768', width: 768, height: 900 },
  { id: 'w1280', width: 1280, height: 800 },
  { id: 'zoom200', width: 640, height: 400 },
  { id: 'reflow320', width: 320, height: 640 },
] as const;

export type MatrixEntry = { page: string; state: PageSample['states'][number]; config: Config['id']; sample: string };

/** Pure: one entry per page, state and configuration. The browser spec walks this list and a test counts it. */
export function buildMatrix(samples: readonly PageSample[]): MatrixEntry[] {
  return samples.flatMap((page) =>
    page.states.flatMap((state) =>
      CONFIGS.map((config) => ({ page: page.id, state, config: config.id, sample: page.sample })),
    ),
  );
}
