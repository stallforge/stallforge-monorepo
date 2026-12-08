export type SafeLink =
  | { kind: 'route'; id: string }
  | { kind: 'path'; href: string }
  | { kind: 'external'; href: string; rel: 'noopener noreferrer'; target: '_blank' };

// Control characters, whitespace of every kind and backslashes: browsers drop tabs and newlines inside a scheme and read
// a backslash as a slash, so a value that has any of them is refused instead of cleaned.
function hasUnsafeCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || ch === '\\')
      return true;
  }
  return false;
}
const ROUTE_ID = /^route:[a-z][a-z0-9_.:/-]{0,100}$/;
const PATH = /^\/[A-Za-z0-9._~%!$&'()*+,;=:@/?#-]*$/;

/** Returns how a link renders, or null when it must not render as a link. Never throws. */
export function safeLink(value: unknown): SafeLink | null {
  if (typeof value !== 'string' || value === '' || value.length > 2000) return null;
  if (hasUnsafeCharacter(value)) return null;
  if (ROUTE_ID.test(value)) return { kind: 'route', id: value.slice('route:'.length) };
  if (value.startsWith('/')) {
    if (value.startsWith('//') || !PATH.test(value)) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(value.split(/[?#]/)[0] ?? value);
    } catch {
      return null;
    }
    return decoded.split('/').includes('..') ? null : { kind: 'path', href: value };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '') return null;
  return { kind: 'external', href: url.href, rel: 'noopener noreferrer', target: '_blank' };
}
