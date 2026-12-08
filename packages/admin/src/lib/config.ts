export type AdminConfig = {
  api_base: string;
  same_origin: boolean;
};

function isAllowedApiBase(value: string): boolean {
  if (value === '') return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    return true;
  }
  return false;
}

/** Always resolve under the admin base (`/admin/…`), not the current route. `/admin` without a trailing slash would otherwise make `config.json` resolve to `/config.json`. */
export function configHref(
  origin: string = globalThis.location.origin,
  base: string = typeof import.meta.env?.BASE_URL === 'string' && import.meta.env.BASE_URL !== ''
    ? import.meta.env.BASE_URL
    : '/admin/',
): string {
  const root = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${root}config.json`, origin).href;
}

export async function loadConfig(fetchImpl: typeof fetch = fetch): Promise<AdminConfig> {
  const href = configHref();
  const response = await fetchImpl(href, { credentials: 'omit', cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`config.json returned ${response.status}`);
  }
  const body: unknown = await response.json();
  if (body === null || typeof body !== 'object') {
    throw new Error('config.json must be an object');
  }
  const record = body as Record<string, unknown>;
  if (typeof record.api_base !== 'string' || typeof record.same_origin !== 'boolean') {
    throw new Error('config.json is missing api_base or same_origin');
  }
  if (!isAllowedApiBase(record.api_base)) {
    throw new Error('config.json api_base is not allowed');
  }
  return { api_base: record.api_base, same_origin: record.same_origin };
}
