import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SignInForm } from '../../../components/account/forms.tsx';
import { copy } from '../../../copy/account.ts';
import { accountCookie } from '../../../lib/account-session.ts';
import { readEnv } from '../../../lib/env.ts';
import { safeReturnPath } from '../../../lib/redirect.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.signInTitle };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const env = readEnv(process.env);
  const next = safeReturnPath(typeof params.next === 'string' ? params.next : '', env.siteUrl);
  // Presence only: a stale cookie shows the form again, and the first call clears it.
  if (accountCookie.read(await cookies()) !== null && params.expired !== '1') redirect(next);
  return (
    <div className="account-page">
      <h1>{copy.signInTitle}</h1>
      {params.expired === '1' ? <p role="status">{copy.sessionExpired}</p> : null}
      <SignInForm next={next} />
    </div>
  );
}
