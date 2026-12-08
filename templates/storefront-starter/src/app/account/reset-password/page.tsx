import Link from 'next/link';
import { ResetForm } from '../../../components/account/forms.tsx';
import { copy } from '../../../copy/account.ts';
import { passwordRuleText } from '../../../lib/account.ts';

export const dynamic = 'force-dynamic';
// The no-referrer header is set for this path in next.config.mjs; the metadata tag covers a client navigation too.
export const metadata = { title: copy.resetTitle, referrer: 'no-referrer' as const, robots: { index: false } };

const STATES: Record<string, string> = { done: copy.resetDone, used: copy.tokenUsed, expired: copy.resetExpired };

export default async function ResetPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; state?: string }>;
}) {
  const { token, state } = await searchParams;
  if (typeof state === 'string' && state in STATES) {
    return (
      <div className="account-page">
        <h1>{copy.resetTitle}</h1>
        <p role="status">{STATES[state]}</p>
        <p>
          {state === 'done' ? (
            <Link href="/account/sign-in">{copy.signInSubmit}</Link>
          ) : (
            <Link href="/account/forgot-password">{copy.requestNewLink}</Link>
          )}
        </p>
      </div>
    );
  }
  if (typeof token !== 'string' || token === '') {
    return (
      <div className="account-page">
        <h1>{copy.resetTitle}</h1>
        <p>{copy.resetExpired}</p>
        <Link href="/account/forgot-password">{copy.requestNewLink}</Link>
      </div>
    );
  }
  return (
    <div className="account-page">
      <h1>{copy.resetTitle}</h1>
      <ResetForm token={token} rule={passwordRuleText()} />
    </div>
  );
}
