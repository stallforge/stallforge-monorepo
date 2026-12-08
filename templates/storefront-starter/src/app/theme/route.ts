import { type NextRequest, NextResponse } from 'next/server';
import { isTheme, safeReturnPath } from '../../lib/redirect.ts';
import { store } from '../../lib/store.ts';

export function GET(request: NextRequest) {
  const { env } = store();
  const value = request.nextUrl.searchParams.get('theme');
  const target = new URL(safeReturnPath(request.headers.get('referer'), env.siteUrl, '/'), env.siteUrl);
  const response = NextResponse.redirect(target, 303);
  if (isTheme(value)) {
    response.cookies.set('theme', value, {
      path: '/',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 365,
      secure: env.siteUrl.startsWith('https://'),
      httpOnly: false,
    });
  }
  return response;
}
