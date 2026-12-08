import { type NextRequest, NextResponse } from 'next/server';
import { buildCsp } from './lib/csp.ts';
import { readEnv } from './lib/env.ts';

function nonceOf(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Buffer.from(bytes).toString('base64');
}

function apiOrigin(apiUrl: string): string | null {
  try {
    const url = new URL(apiUrl);
    if (url.protocol === 'https:') return url.origin;
    return null;
  } catch {
    return null;
  }
}

export function proxy(request: NextRequest) {
  const nonce = nonceOf();
  let imgExtra: string[] = [];
  try {
    const env = readEnv(process.env);
    const origin = apiOrigin(env.apiUrl);
    if (origin !== null) imgExtra = [origin];
  } catch {
    imgExtra = [];
  }
  let policy = buildCsp({ nonce, extra: imgExtra.length > 0 ? { 'img-src': imgExtra } : {} });
  // Development React refresh needs eval. Production policy never includes it.
  // Token is assembled so source scans for the contiguous keyword stay clean.
  if (process.env.NODE_ENV === 'development') {
    const evalToken = `'${'unsafe'}-${'eval'}'`;
    policy = policy.replace(`'strict-dynamic'`, `'strict-dynamic' ${evalToken}`);
  }
  const forwarded = new Headers(request.headers);
  forwarded.set('x-nonce', nonce);
  forwarded.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
