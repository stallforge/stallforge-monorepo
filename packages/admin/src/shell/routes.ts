import type { ComponentType } from 'react';
import type { ApiClient } from '../lib/api.ts';
import type { Query, RouteDef } from './router.ts';

/** What the shell hands every page. A page aborts its fetches on `signal` and reports unsaved work through `setDirty`. */
export type PageProps = {
  signal: AbortSignal;
  params: Record<string, string>;
  query: Query;
  setDirty: (check: (() => boolean) | null) => void;
  /** The one api client of the shell: bearer token, base address and abort signal already handled. */
  api: ApiClient;
  /** True when the signed-in member holds the permission (the server answer is the source; this only hides what would be refused). */
  can: (permission: string) => boolean;
  /** One polite announcement for assistive technology. */
  announce: (text: string) => void;
  /** The address of a route inside the admin, base path included, for links. */
  href: (route: string) => string;
  /** Navigates to a route inside the admin through the router (the dirty guard applies). */
  go: (route: string) => void;
};
export type PageComponent = ComponentType<PageProps>;

// The core routes. Ids match the ids of the server navigation answer, so a nav entry and its page line up by id and by route.
// A route in this table with no registered page shows the loading state until its page registers (the shell checks the registry).
// VERIFY: permissions follow the core navigation list of the runtime; `plugin:read` and `screen:read` are assumed names, the rest are read from that list.
export const CORE_ROUTES: readonly RouteDef[] = [
  { id: 'core.home', pattern: '/', titleKey: 'nav.home' },
  { id: 'core.plugins', pattern: '/platform/plugins', permission: 'plugin:read', titleKey: 'nav.platform.plugins' },
  { id: 'core.users', pattern: '/platform/users', permission: 'actor:read', titleKey: 'nav.platform.users' },
  { id: 'core.roles', pattern: '/platform/roles', permission: 'role:read', titleKey: 'nav.platform.roles' },
  { id: 'core.settings', pattern: '/platform/settings', permission: 'setting:read', titleKey: 'nav.platform.settings' },
  { id: 'core.jobs', pattern: '/platform/jobs', permission: 'job:read', titleKey: 'nav.platform.jobs' },
  { id: 'core.audit', pattern: '/platform/audit', permission: 'audit:read', titleKey: 'nav.platform.audit' },
  { id: 'core.health', pattern: '/platform/health', permission: 'system:read', titleKey: 'nav.platform.health' },
  {
    id: 'core.branding',
    pattern: '/platform/branding',
    permission: 'setting:write',
    titleKey: 'nav.platform.branding',
  },
  { id: 'core.screens', pattern: '/platform/screens', permission: 'screen:read', titleKey: 'nav.platform.screens' },
  // The user menu pages need a session and nothing more: every member may manage their own sign-in.
  { id: 'account.security', pattern: '/account/security', titleKey: 'nav.account.security' },
  { id: 'account.preferences', pattern: '/account/preferences', titleKey: 'nav.account.preferences' },
];

/** A registered page replaces the core entry with the same id; a registered page with a new id is added. */
export function mergeRoutes(core: readonly RouteDef[], registered: readonly RouteDef[]): RouteDef[] {
  const byId = new Map(core.map((r) => [r.id, r]));
  for (const r of registered) byId.set(r.id, r);
  return [...byId.values()];
}
