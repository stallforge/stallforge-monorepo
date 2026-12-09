export const ICON_NAMES = [
  'check',
  'chevron-down',
  'chevron-up',
  'circle',
  'clock',
  'close',
  'copy',
  'download',
  'error',
  'heart',
  'home',
  'layout',
  'menu',
  'more',
  'palette',
  'puzzle',
  'scroll',
  'search',
  'settings',
  'shield',
  'users',
  'warning',
] as const;

export type IconName = (typeof ICON_NAMES)[number];

const KNOWN = new Set<string>(ICON_NAMES);

/** Map a server nav icon slug to a drawn icon; unknown slugs fall back to circle. */
export function resolveNavIcon(name: string): IconName {
  return KNOWN.has(name) ? (name as IconName) : 'circle';
}
