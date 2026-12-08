import { COPY } from '../../copy/common.ts';

export type NavLink = { href: string; label: string };

export function Header({
  storeName,
  links,
  cartCount = null,
  signedIn = false,
}: {
  storeName: string;
  links: NavLink[];
  cartCount?: number | null;
  signedIn?: boolean;
}) {
  const accountHref = signedIn ? '/account' : '/account/sign-in';
  const accountLabel = signedIn ? COPY.account : COPY.signIn;
  const primary = links.slice(0, 5);
  const nav = (
    <>
      {primary.map((link) => (
        <a key={link.href} href={link.href}>
          {link.label}
        </a>
      ))}
      <a href="/shop">{COPY.allProducts}</a>
    </>
  );
  const cartLabel = cartCount === null || cartCount === undefined ? COPY.cart : `${COPY.cart}, ${cartCount} items`;
  const cartText = cartCount === null || cartCount === undefined ? COPY.cart : `${COPY.cart} (${cartCount})`;
  return (
    <header className="site-header">
      <div className="wrap site-header__inner">
        <a className="site-header__brand" href="/">
          {storeName}
        </a>
        <nav className="site-nav" aria-label="Main">
          {nav}
        </nav>
        <div className="site-header__actions">
          <search>
            <form className="search-form" action="/search" method="get">
              <label className="visually-hidden" htmlFor="site-search">
                {COPY.searchLabel}
              </label>
              <input id="site-search" type="search" name="q" autoComplete="off" />
              <button className="button-secondary" type="submit">
                {COPY.search}
              </button>
            </form>
          </search>
          <a href={accountHref}>{accountLabel}</a>
          <a href="/cart" aria-label={cartLabel}>
            {cartText}
          </a>
          <details className="site-header__menu">
            <summary>{COPY.menu}</summary>
            <div className="site-header__panel">
              <nav aria-label="Main">{nav}</nav>
              <a href={accountHref}>{accountLabel}</a>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
