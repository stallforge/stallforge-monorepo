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

export async function loadConfig(fetchImpl: typeof fetch = fetch): Promise<AdminConfig> {
  const href = new URL('config.json', globalThis.location.href).href;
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
