// The frozen object a plugin module receives. Every method is asynchronous or returns plain data, so the same
// surface can be carried over a message bridge later. The session token lives only inside the closure of `api.fetch`.
import { HOST_BODY_BYTES, HOST_CONCURRENCY } from '../brand/limits.ts';

export { HOST_BODY_BYTES, HOST_CONCURRENCY };

export type HostResponse = { status: number; headers: Record<string, string>; body: unknown };
export type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
export type Transport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  status: number;
  headers: { forEach(cb: (value: string, key: string) => void): void };
  text(): Promise<string>;
}>;
export type HostOptions = {
  plugin: string;
  locale: string;
  identityId: string;
  permissions: readonly string[];
  theme: 'light' | 'dark';
  token: string;
  apiBase: string;
  transport: Transport;
  t: (key: string, params?: Record<string, string | number>) => string;
  navigate: (path: string) => void;
  announce: (text: string) => void;
  setDirty: (flag: boolean) => void;
};

export class HostError extends Error {
  readonly code: 'path' | 'method' | 'body_too_large' | 'busy' | 'header';
  constructor(code: HostError['code'], message: string) {
    super(message);
    this.name = 'HostError';
    this.code = code;
  }
}

/** A path must start with /api/ and stay a plain path: no scheme, no host, no climbing, no control characters. */
export function hostPathAllowed(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 500 || !path.startsWith('/api/')) return false;
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || ch === '\\') return false;
  }
  if (path.includes('//') || path.includes('#')) return false;
  let decoded: string;
  try {
    const bare = path.split('?')[0] ?? path;
    decoded = decodeURIComponent(bare);
  } catch {
    return false;
  }
  return !decoded.split('/').some((segment) => segment === '..' || segment === '.');
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const REQUEST_HEADERS = new Set(['content-type', 'idempotency-key', 'accept']);
const RESPONSE_HEADERS = new Set(['content-type', 'retry-after', 'x-request-id', 'idempotent-replayed']);

export function createHost(options: HostOptions) {
  let inFlight = 0;
  const fetchApi = async (path: string, init: FetchInit = {}): Promise<HostResponse> => {
    if (!hostPathAllowed(path)) throw new HostError('path', 'A module may only call paths that start with /api/.');
    const method = (init.method ?? 'GET').toUpperCase();
    if (!METHODS.has(method)) throw new HostError('method', 'That method is not allowed.');
    if (
      init.body !== undefined &&
      (typeof init.body !== 'string' || new TextEncoder().encode(init.body).length > HOST_BODY_BYTES)
    ) {
      throw new HostError('body_too_large', 'The request body is larger than 1 MB.');
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      if (!REQUEST_HEADERS.has(name.toLowerCase())) {
        throw new HostError('header', `The header ${name.slice(0, 40)} is not allowed.`);
      }
      headers[name.toLowerCase()] = String(value).slice(0, 255);
    }
    if (inFlight >= HOST_CONCURRENCY) throw new HostError('busy', 'Too many requests are in flight.');
    inFlight++;
    try {
      const res = await options.transport(`${options.apiBase}${path}`, {
        method,
        headers: { ...headers, authorization: `Bearer ${options.token}`, 'x-admin-request': '1' },
        body: init.body,
      });
      const out: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        if (RESPONSE_HEADERS.has(key.toLowerCase())) out[key.toLowerCase()] = value;
      });
      const text = await res.text();
      let body: unknown = text;
      if ((out['content-type'] ?? '').includes('json')) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
      return { status: res.status, headers: out, body };
    } finally {
      inFlight--;
    }
  };
  const host = {
    version: 1 as const,
    plugin: options.plugin,
    locale: options.locale,
    api: Object.freeze({ fetch: fetchApi }),
    t: options.t,
    navigate: (path: string) => options.navigate(path),
    announce: (text: string) => options.announce(String(text).slice(0, 300)),
    setDirty: (flag: boolean) => options.setDirty(flag === true),
    session: Object.freeze({
      identityId: options.identityId,
      permissions: Object.freeze([...options.permissions]),
    }),
    theme: Object.freeze({ name: options.theme }),
  };
  return Object.freeze(host);
}
