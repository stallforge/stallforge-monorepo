import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { cookieOptions } from '../../lib/cart-session.ts';
import { safeReturnPath } from '../../lib/redirect.ts';
import { store } from '../../lib/store.ts';

function returnPath(next: string | null, referer: string | null, siteUrl: string): string {
  if (next?.startsWith('/') && !next.startsWith('//')) return next;
  return safeReturnPath(referer, siteUrl, '/');
}

export async function GET(request: Request) {
  const { env, client } = store();
  const url = new URL(request.url);
  const wanted = (url.searchParams.get('country') ?? '').toUpperCase();
  const listed = await client.listRegions({}).catch(() => null);
  const codes = listed?.ok ? listed.body.items.map((item) => item.code) : [];
  const target = new URL(
    returnPath(url.searchParams.get('next'), request.headers.get('referer'), env.siteUrl),
    env.siteUrl,
  );
  const response = NextResponse.redirect(target, 303);
  if (codes.includes(wanted)) {
    const jar = await cookies();
    const options = { ...cookieOptions(env.siteUrl), httpOnly: false };
    jar.set('country', wanted, options);
    response.cookies.set('country', wanted, options);
  }
  return response;
}
