import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { exportFlow } from '../../../../lib/account.ts';
import { readEnv } from '../../../../lib/env.ts';
import { originAllowed } from '../../../../lib/redirect.ts';
import { store } from '../../../../lib/store.ts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const env = readEnv(process.env);
  // Present and different means a cross-site form post; an absent Origin is a same-origin navigation in current browsers.
  if (!originAllowed(request.headers.get('origin'), env.siteUrl)) return new Response(null, { status: 403 });

  const result = await exportFlow({ client: store().client, cookies: await cookies(), siteUrl: env.siteUrl });
  if (result.kind === 'signed_out') {
    return NextResponse.redirect(new URL('/account/sign-in?next=%2Faccount%2Fprivacy&expired=1', env.siteUrl), 303);
  }
  if (result.kind === 'unavailable')
    return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  return new Response(result.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="my-data.json"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
// The body is never logged.
