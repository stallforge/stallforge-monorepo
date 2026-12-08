const EXTRA = ['script-src', 'frame-src', 'connect-src', 'img-src', 'style-src', 'font-src'] as const;
type Directive = (typeof EXTRA)[number];
export type CspExtra = Partial<Record<Directive, string[]>>;

// An exact https origin: no wildcard, path, space, semicolon or quote can match.
const ORIGIN = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?$/;

function origins(directive: Directive, list: string[] | undefined): string[] {
  return (list ?? []).map((value) => {
    if (!ORIGIN.test(value)) throw new Error(`${directive}: "${value.slice(0, 80)}" is not an exact https origin`);
    return value;
  });
}

export function buildCsp({ nonce, extra = {} }: { nonce: string; extra?: CspExtra }): string {
  if (!/^[A-Za-z0-9+/_=-]{16,}$/.test(nonce)) throw new Error('the nonce must be at least 16 base64 characters');
  for (const key of Object.keys(extra)) {
    if (!(EXTRA as readonly string[]).includes(key)) throw new Error(`${key} cannot take extra origins`);
  }
  const frames = origins('frame-src', extra['frame-src']);
  // img-src is narrowed to self, data, and declared origins (API media host), not a blanket https:.
  const parts: string[] = [
    "default-src 'none'",
    ['script-src', `'nonce-${nonce}'`, "'strict-dynamic'", ...origins('script-src', extra['script-src'])].join(' '),
    ['style-src', "'self'", `'nonce-${nonce}'`, ...origins('style-src', extra['style-src'])].join(' '),
    ['img-src', "'self'", 'data:', ...origins('img-src', extra['img-src'])].join(' '),
    ['font-src', "'self'", ...origins('font-src', extra['font-src'])].join(' '),
    ['connect-src', "'self'", ...origins('connect-src', extra['connect-src'])].join(' '),
    ...(frames.length > 0 ? [['frame-src', ...frames].join(' ')] : []),
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ];
  return parts.join('; ');
}
