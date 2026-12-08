export type ApiConfig = { apiBase: string; sameOrigin: boolean };

export type ApiClient = {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown, options?: { idempotencyKey?: string }): Promise<T>;
};

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function joinBase(apiBase: string, path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (apiBase === '') return normalized;
  return `${apiBase.replace(/\/$/, '')}${normalized}`;
}

export function createApi({
  apiBase,
  getToken,
  fetchImpl = fetch,
}: {
  apiBase: string;
  getToken: () => string | null;
  fetchImpl?: typeof fetch;
}): ApiClient {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: { idempotencyKey?: string },
  ): Promise<T> {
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
    });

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
      const errorBody = parsed as { error?: { code?: string; message?: string } } | null;
      const code = errorBody?.error?.code ?? 'request_failed';
      const message = errorBody?.error?.message ?? `Request failed with ${response.status}`;
      throw new ApiError(response.status, code, message);
    }

    return parsed as T;
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body, options) => request('POST', path, body, options),
  };
}
