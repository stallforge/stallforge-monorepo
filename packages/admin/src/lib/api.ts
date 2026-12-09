export type ApiConfig = { apiBase: string; sameOrigin: boolean };

export type RequestOptions = {
  idempotencyKey?: string;
  signal?: AbortSignal;
  body?: unknown;
};

export type ApiClient = {
  get<T>(path: string, options?: RequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  delete<T>(path: string, options?: RequestOptions): Promise<T>;
};

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details: unknown = undefined,
    retryAfterSeconds: number | undefined = undefined,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function joinBase(apiBase: string, path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (apiBase === '') return normalized;
  return `${apiBase.replace(/\/$/, '')}${normalized}`;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || header === '') return undefined;
  const asNumber = Number(header);
  if (Number.isFinite(asNumber) && asNumber >= 0) return Math.floor(asNumber);
  const when = Date.parse(header);
  if (!Number.isFinite(when)) return undefined;
  const seconds = Math.ceil((when - Date.now()) / 1000);
  return Math.max(0, seconds);
}

export function createApi({
  apiBase,
  getToken,
  fetchImpl = fetch,
  onUnauthorized,
}: {
  apiBase: string;
  getToken: () => string | null;
  fetchImpl?: typeof fetch;
  /** Called when the server answers 401 so the session store can clear the bearer. */
  onUnauthorized?: () => void;
}): ApiClient {
  async function request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const token = getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    if (options?.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

    const response = await fetchImpl(joinBase(apiBase, path), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      signal: options?.signal,
    });

    if (response.status === 401) onUnauthorized?.();

    if (response.status === 204) return undefined as T;

    let parsed: unknown = null;
    const text = await response.text();
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const errorBody = parsed as { error?: { code?: string; message?: string; details?: unknown } } | null;
      const code = errorBody?.error?.code ?? 'request_failed';
      const message = errorBody?.error?.message ?? `Request failed with ${response.status}`;
      throw new ApiError(
        response.status,
        code,
        message,
        errorBody?.error?.details,
        parseRetryAfter(response.headers.get('retry-after')),
      );
    }

    return parsed as T;
  }

  return {
    get: (path, options) => request('GET', path, undefined, options),
    post: (path, body, options) => request('POST', path, body, options),
    put: (path, body, options) => request('PUT', path, body, options),
    patch: (path, body, options) => request('PATCH', path, body, options),
    delete: (path, options) => request('DELETE', path, options?.body, options),
  };
}
