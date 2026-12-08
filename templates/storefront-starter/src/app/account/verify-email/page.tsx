import Link from 'next/link';
import { VerifyForm } from '../../../components/account/forms.tsx';
import { copy } from '../../../copy/account.ts';

export const dynamic = 'force-dynamic';
// The no-referrer header is set for this path in next.config.mjs; the metadata tag covers a client navigation too.
export const metadata = { title: copy.verifyTitle, referrer: 'no-referrer' as const, robots: { index: false } };

const STATES: Record<string, string> = { done: copy.verifyDone, used: copy.tokenUsed, expired: copy.verifyExpired };

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; state?: string }>;
}) {
  const { token, state } = await searchParams;
  if (typeof state === 'string' && state in STATES) {
    return (
      <div className="account-page">
        <h1>{copy.verifyTitle}</h1>
        <p role="status">{STATES[state]}</p>
        <p>
          {state === 'done' ? (
            <Link href="/account/sign-in">{copy.signInSubmit}</Link>
          ) : (
            <Link href="/account">{copy.requestNewLink}</Link>
          )}
        </p>
      </div>
    );
  }
  if (typeof token !== 'string' || token === '') {
    return (
      <div className="account-page">
        <h1>{copy.verifyTitle}</h1>
        <p>{copy.verifyExpired}</p>
        <Link href="/account">{copy.requestNewLink}</Link>
      </div>
    );
  }
  return (
    <div className="account-page">
      <h1>{copy.verifyTitle}</h1>
      <VerifyForm token={token} />
    </div>
  );
}
