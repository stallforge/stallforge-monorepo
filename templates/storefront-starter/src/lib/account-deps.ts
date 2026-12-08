import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { AccountDeps } from './account.ts';
import type { SessionOutcome } from './account-session.ts';
import { safeReturnPath } from './redirect.ts';
import { store } from './store.ts';

export async function accountDeps(): Promise<AccountDeps> {
  const { client, env } = store();
  return { client, cookies: await cookies(), siteUrl: env.siteUrl };
}

/** Pages call this with the outcome of a signed-in read. A missing or expired session redirects to sign in and keeps the destination. */
export function answerOrRedirect<T extends { ok: boolean }>(
  outcome: SessionOutcome<T>,
  next: string,
  siteUrl: string,
): T | null {
  if (outcome.kind === 'signed_out')
    redirect(`/account/sign-in?next=${encodeURIComponent(safeReturnPath(next, siteUrl))}&expired=1`);
  return outcome.kind === 'answer' ? outcome.result : null; // null: the section shows its own error line
}
