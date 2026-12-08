import { cookies } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { copy } from '../../copy/account.ts';
import { accountCookie } from '../../lib/account-session.ts';
import { signOutAction } from '../actions/account.ts';

const LINKS = [
  ['/account', copy.navOverview],
  ['/account/orders', copy.navOrders],
  ['/account/addresses', copy.navAddresses],
  ['/account/profile', copy.navProfile],
  ['/account/privacy', copy.navPrivacy],
] as const;

// The public pages (sign in, register, forgot, reset, verify) live under /account too, so this layout renders the
// side list only when the cookie is present. VERIFY: put the public pages in a route group such as (public) if the
// conditional shell gets awkward; the URLs the plugin links to do not change.
export default async function AccountLayout({ children }: { children: ReactNode }) {
  if (accountCookie.read(await cookies()) === null) return <>{children}</>;
  const nav = (
    <ul>
      {LINKS.map(([href, label]) => (
        <li key={href}>
          <Link href={href}>{label}</Link>
        </li>
      ))}
      <li>
        <form action={signOutAction} method="post">
          <button type="submit" className="link-button">
            {copy.signOut}
          </button>
        </form>
      </li>
    </ul>
  );
  return (
    <div className="account-shell">
      <nav aria-label={copy.navLabel} className="account-nav-wide">
        {nav}
      </nav>
      <details className="account-nav-narrow">
        <summary>{copy.navMenu}</summary>
        <nav aria-label={copy.navLabel}>{nav}</nav>
      </details>
      <div className="account-main">{children}</div>
    </div>
  );
}
