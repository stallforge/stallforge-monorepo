// The session cookie: host-prefixed, so it needs Secure, Path=/ and no Domain.
export const SESSION_COOKIE = '__Host-sid';

// Cookie mode needs an https public URL, or a localhost one (browsers accept Secure cookies there).
export function cookieModeFor(publicUrl) {
  if (typeof publicUrl !== 'string' || publicUrl === '') return false;
  let url;
  try {
    url = new URL(publicUrl);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  );
}

const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
export const serializeSessionCookie = (token, maxAgeSeconds) =>
  `${SESSION_COOKIE}=${token}; ${ATTRIBUTES}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
export const clearSessionCookie = () => `${SESSION_COOKIE}=; ${ATTRIBUTES}; Max-Age=0`;

export function readCookie(header, name) {
  if (typeof header !== 'string' || header.length > 4096) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null;
  }
  return null;
}
