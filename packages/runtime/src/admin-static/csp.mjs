// Content security policy for the admin shell. No directive allows inline code or eval.
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const HASH = /^[A-Za-z0-9+/=]{44}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/;

function assertSafe(label, value, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new TypeError(`${label} is not a safe CSP token`);
  }
  if (/[;'"\s]/.test(value)) throw new TypeError(`${label} must not contain separators`);
}

export function buildAdminCsp({ nonce = null, importMapHash = null, apiOrigin = null } = {}) {
  if (nonce === null && importMapHash === null) throw new TypeError('a nonce or an import map hash is required');
  if (nonce !== null) assertSafe('nonce', nonce, NONCE);
  if (importMapHash !== null) assertSafe('import map hash', importMapHash, HASH);
  if (apiOrigin !== null) assertSafe('api origin', apiOrigin, ORIGIN);
  const api = apiOrigin === null ? [] : [apiOrigin];
  const scriptInline = nonce === null ? `'sha256-${importMapHash}'` : `'nonce-${nonce}'`;
  return [
    "default-src 'none'",
    `script-src 'self' ${scriptInline}${api.map((o) => ` ${o}`).join('')}`,
    "style-src 'self'",
    `img-src 'self'${api.map((o) => ` ${o}`).join('')}`,
    `connect-src 'self'${api.map((o) => ` ${o}`).join('')}`,
    "font-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
