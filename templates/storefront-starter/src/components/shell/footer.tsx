import { BRAND } from '../../brand/index.ts';
import { COPY } from '../../copy/common.ts';

export type RegionOption = { code: string; name: string };
export type PolicyLinks = { termsUrl?: string; privacyUrl?: string };

export function Footer({
  storeName,
  regions,
  policy,
  theme,
}: {
  storeName: string;
  regions: RegionOption[];
  policy: PolicyLinks;
  theme: string;
}) {
  return (
    <footer className="site-footer">
      <div className="wrap site-footer__inner">
        <div>
          <p>{storeName}</p>
          <p className="made-with">{BRAND.madeWith}</p>
        </div>
        <div>
          <h2>{COPY.shop}</h2>
          <ul>
            <li>
              <a href="/products">{COPY.allProducts}</a>
            </li>
          </ul>
        </div>
        <div>
          <h2>{COPY.help}</h2>
          <ul>
            <li>
              <a href="/contact">{COPY.contact}</a>
            </li>
          </ul>
        </div>
        <div>
          <h2>{COPY.legal}</h2>
          <ul>
            {policy.termsUrl ? (
              <li>
                <a href={policy.termsUrl}>{COPY.terms}</a>
              </li>
            ) : null}
            {policy.privacyUrl ? (
              <li>
                <a href={policy.privacyUrl}>{COPY.privacy}</a>
              </li>
            ) : null}
            <li>
              <a href="/contact">{COPY.contact}</a>
            </li>
          </ul>
        </div>
      </div>
      <div className="wrap">
        <form className="footer-form" action="/country" method="get">
          <label>
            {COPY.shipTo}
            <select name="country" defaultValue={regions[0]?.code ?? ''}>
              {regions.map((region) => (
                <option key={region.code} value={region.code}>
                  {region.name}
                </option>
              ))}
            </select>
          </label>
          <button className="button-secondary" type="submit">
            {COPY.apply}
          </button>
        </form>
        <form className="footer-form" action="/theme" method="get">
          <label>
            {COPY.theme}
            <select name="theme" defaultValue={theme}>
              <option value="system">{COPY.themeSystem}</option>
              <option value="light">{COPY.themeLight}</option>
              <option value="dark">{COPY.themeDark}</option>
            </select>
          </label>
          <button className="button-secondary" type="submit">
            {COPY.apply}
          </button>
        </form>
      </div>
    </footer>
  );
}
