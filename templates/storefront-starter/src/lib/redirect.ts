const MAX_LENGTH = 2000;

function hasControlOrBackslash(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

/** Returns a same-site path with its query, or the fallback. Never returns an absolute URL. */
export function safeReturnPath(value: unknown, siteUrl: string, fallback = '/account'): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_LENGTH || hasControlOrBackslash(value)) {
    return fallback;
  }
  if (value.startsWith('/')) return value.startsWith('//') ? fallback : value;
  try {
    const url = new URL(value);
    if (url.origin !== new URL(siteUrl).origin) return fallback;
    const path = `${url.pathname}${url.search}`;
    return path.startsWith('//') ? fallback : path;
  } catch {
    return fallback;
  }
}

/** True when the Origin header is absent (a same-origin navigation) or names this site. */
export function originAllowed(origin: string | null, siteUrl: string): boolean {
  if (origin === null) return true;
  try {
    return new URL(origin).origin === new URL(siteUrl).origin && origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const isTheme = (value: unknown): value is Theme =>
  typeof value === 'string' && (THEMES as readonly string[]).includes(value);
