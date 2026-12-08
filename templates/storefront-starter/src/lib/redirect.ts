/** Returns a same-origin path from a Referer header, or "/" when it is missing or points elsewhere. */
export function safeReturnPath(referer: string | null | undefined, siteUrl: string): string {
  if (referer === null || referer === undefined || !URL.canParse(referer)) return '/';
  const target = new URL(referer);
  if (target.origin !== new URL(siteUrl).origin) return '/';
  const path = `${target.pathname}${target.search}`;
  return path.startsWith('/') && !path.startsWith('//') ? path : '/';
}

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const isTheme = (value: unknown): value is Theme =>
  typeof value === 'string' && (THEMES as readonly string[]).includes(value);
