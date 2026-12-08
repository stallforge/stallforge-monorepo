import type { ReactNode } from 'react';
import { Forbidden } from '../pages/forbidden.tsx';
import { NotFound } from '../pages/not-found.tsx';
import type { NavEntry } from '../shell/nav-model.ts';
import type { Resolved } from '../shell/router.ts';

/** Decides what a resolved path shows. The render function for the page runs only for a `page` result, so a forbidden route never starts its loader. */
export function Guard({
  resolved,
  home,
  onGo,
  children,
}: {
  resolved: Resolved;
  home: NavEntry | null;
  onGo: (route: string) => void;
  children: (page: Extract<Resolved, { kind: 'page' }>) => ReactNode;
}) {
  if (resolved.kind === 'forbidden') return <Forbidden permission={resolved.permission} home={home} onGo={onGo} />;
  if (resolved.kind === 'not-found') return <NotFound home={home} onGo={onGo} />;
  return <>{children(resolved)}</>;
}
