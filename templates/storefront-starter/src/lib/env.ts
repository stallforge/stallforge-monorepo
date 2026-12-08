export type StoreEnv = {
  apiUrl: string;
  publishableKey: string;
  siteUrl: string;
  name: string;
  tagline: string;
  currency: string;
  paymentProvider: string;
};
type Source = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PROVIDER = /^[a-z][a-z0-9_-]{0,63}$/;

function need(source: Source, name: string): string {
  const value = source[name]?.trim();
  if (value === undefined || value === '') throw new Error(`${name} is required`);
  return value;
}

function urlOf(name: string, text: string, rules: { origin: boolean }): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch (cause) {
    throw new Error(`${name} is not a URL`, { cause });
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`${name} must be an https URL (http is allowed only for localhost)`);
  }
  if (url.username !== '' || url.password !== '') throw new Error(`${name} must not carry user info`);
  if (rules.origin && (url.pathname !== '/' || url.search !== '' || url.hash !== '')) {
    throw new Error(`${name} must be an origin with no path, query or fragment`);
  }
  return rules.origin ? url.origin : url.href.replace(/\/$/, '');
}

export function readEnv(source: Source): StoreEnv {
  const currency = need(source, 'STORE_CURRENCY');
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('STORE_CURRENCY must be three capital letters');
  const paymentProvider = source.STORE_PAYMENT_PROVIDER;
  if (typeof paymentProvider !== 'string' || !PROVIDER.test(paymentProvider)) {
    throw new Error('STORE_PAYMENT_PROVIDER is required and must be a lower-case provider name such as manual');
  }
  return {
    apiUrl: urlOf('STORE_API_URL', need(source, 'STORE_API_URL'), { origin: false }),
    publishableKey: need(source, 'STORE_PUBLISHABLE_KEY'),
    siteUrl: urlOf('STORE_SITE_URL', need(source, 'STORE_SITE_URL'), { origin: true }),
    name: need(source, 'STORE_NAME'),
    tagline: source.STORE_TAGLINE?.trim() ?? '',
    currency,
    paymentProvider,
  };
}
