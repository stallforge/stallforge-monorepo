import Link from 'next/link';
import { copy } from '../../copy/account.ts';
import { getMe } from '../../lib/account.ts';
import { accountDeps, answerOrRedirect } from '../../lib/account-deps.ts';
import { claimOrdersAction, sendVerificationAction } from '../actions/account.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.homeTitle };

type Me = { customer: { first_name: string | null }; email_verified: boolean }; // VERIFY: the generated getMe answer type

export default async function AccountHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const deps = await accountDeps();
  const answer = answerOrRedirect(await getMe(deps), '/account', deps.siteUrl);
  if (answer === null || !answer.ok)
    return (
      <div className="account-page">
        <h1>{copy.homeTitle}</h1>
        <p role="alert">{copy.sectionError}</p>
      </div>
    );
  const me = answer.body as Me;
  const notice =
    params.merged === '1'
      ? copy.mergedNotice
      : params.merged === 'failed'
        ? copy.mergeFailedNotice
        : (copy.notices[params.notice ?? ''] ?? null);
  return (
    <div className="account-page">
      <h1>{me.customer.first_name ? copy.greeting(me.customer.first_name) : copy.homeTitle}</h1>
      {notice ? <p role="status">{notice}</p> : null}
      {me.email_verified ? null : (
        <section aria-labelledby="verify-title">
          <h2 id="verify-title">{copy.verifyNoticeTitle}</h2>
          <p>{copy.verifyNoticeBody}</p>
          <form action={sendVerificationAction}>
            <button type="submit" className="button-secondary">
              {copy.sendVerification}
            </button>
          </form>
        </section>
      )}
      <ul>
        <li>
          <Link href="/account/orders">{copy.navOrders}</Link>
        </li>
        <li>
          <Link href="/account/addresses">{copy.navAddresses}</Link>
        </li>
        <li>
          <Link href="/account/profile">{copy.navProfile}</Link>
        </li>
        <li>
          <Link href="/account/privacy">{copy.navPrivacy}</Link>
        </li>
      </ul>
      <form action={claimOrdersAction}>
        <p>{copy.claimHelp}</p>
        <button type="submit" className="button-secondary">
          {copy.claimOrders}
        </button>
      </form>
    </div>
  );
}
