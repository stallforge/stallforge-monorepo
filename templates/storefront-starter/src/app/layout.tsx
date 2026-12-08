import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { Footer } from '../components/shell/footer.tsx';
import { Header, type NavLink } from '../components/shell/header.tsx';
import { COPY } from '../copy/common.ts';
import { accountCookie } from '../lib/account-session.ts';
import { loadCart } from '../lib/cart.ts';
import { isTheme } from '../lib/redirect.ts';
import { store } from '../lib/store.ts';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/shop.css';
import '../styles/account.css';

export function generateMetadata(): Metadata {
  const { env } = store();
  return { title: { default: env.name, template: `%s - ${env.name}` }, description: env.tagline };
}

async function navLinks(): Promise<NavLink[]> {
  const { client } = store();
  const links: NavLink[] = [];
  try {
    const [categories, collections] = await Promise.all([client.listCategories({}), client.listCollections({})]);
    if (categories.ok) {
      for (const item of categories.body.items.slice(0, 5)) {
        links.push({ href: `/categories/${encodeURIComponent(item.handle)}`, label: item.name });
      }
    }
    if (collections.ok && links.length < 5) {
      for (const item of collections.body.items) {
        if (links.length >= 5) break;
        links.push({ href: `/collections/${encodeURIComponent(item.handle)}`, label: item.name });
      }
    }
  } catch {
    // Shell still renders with All products only.
  }
  return links;
}

async function footerData() {
  const { client } = store();
  let regions: { code: string; name: string }[] = [];
  let policy: { termsUrl?: string; privacyUrl?: string } = {};
  try {
    const [regionAnswer, policyAnswer] = await Promise.all([client.listRegions({}), client.getCheckoutPolicy({})]);
    if (regionAnswer.ok) regions = regionAnswer.body.items;
    if (policyAnswer.ok) {
      policy = {
        termsUrl: policyAnswer.body.terms_url || undefined,
        privacyUrl: policyAnswer.body.privacy_url || undefined,
      };
    }
  } catch {
    regions = [];
  }
  return { regions, policy };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading headers forces per-request rendering so the framework can attach the nonce.
  await headers();
  const { env, client } = store();
  const jar = await cookies();
  const signedIn = accountCookie.read(jar) !== null;
  const chosen = jar.get('theme')?.value;
  const theme = isTheme(chosen) ? chosen : 'system';
  const links = await navLinks();
  const { regions, policy } = await footerData();
  let cartCount: number | null = null;
  try {
    const cart = await loadCart({
      client,
      cookies: jar,
      siteUrl: env.siteUrl,
      currency: env.currency,
    });
    if (cart !== null) {
      cartCount = cart.lines.reduce((sum, line) => sum + line.quantity, 0);
    }
  } catch {
    cartCount = null;
  }
  return (
    <html lang="en" data-surface="storefront" data-theme={isTheme(chosen) && chosen !== 'system' ? chosen : undefined}>
      <body>
        <a className="skip-link" href="#main">
          {COPY.skip}
        </a>
        <Header storeName={env.name} links={links} cartCount={cartCount} signedIn={signedIn} />
        <main id="main" className="site-main">
          <div className="wrap">{children}</div>
        </main>
        <Footer storeName={env.name} regions={regions} policy={policy} theme={theme} />
        <noscript>{COPY.noScript}</noscript>
      </body>
    </html>
  );
}
