export class StorefrontNetworkError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'StorefrontNetworkError';
  }
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const OPAQUE_ID = /^[A-Za-z0-9._~-]{1,200}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const BAD_PATH = /[/?#]|\.\./;
const BAD_HEADER = /[\r\n; ]/;

function parseBase(baseUrl) {
  if (typeof baseUrl !== 'string' || baseUrl === '') throw new TypeError('baseUrl is required');
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TypeError('baseUrl is not a valid URL');
  }
  if (url.username !== '' || url.password !== '') throw new TypeError('baseUrl must not carry user info');
  if (url.search !== '' || url.hash !== '') throw new TypeError('baseUrl must not carry a query or fragment');
  if (url.protocol === 'https:') {
    // ok
  } else if (url.protocol === 'http:') {
    if (!LOOPBACK.has(url.hostname)) throw new TypeError('http baseUrl is allowed only on loopback');
  } else {
    throw new TypeError('baseUrl must use https or loopback http');
  }
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  return url;
}

function pathValue(name, value) {
  if (value === undefined || value === null || value === '') {
    throw new TypeError(`path parameter ${name} is required`);
  }
  const text = String(value);
  if (BAD_PATH.test(text)) throw new TypeError(`path parameter ${name} contains a forbidden character`);
  if (!(NAME.test(text) || OPAQUE_ID.test(text))) {
    throw new TypeError(`path parameter ${name} is not a safe value`);
  }
  return encodeURIComponent(text);
}

function buildPath(op, input) {
  return op.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name) => pathValue(name, input[name]));
}

function applyQuery(url, op, input) {
  for (const param of op.params ?? []) {
    if (param.in !== 'query') continue;
    const value = input[param.name];
    if (value === undefined || value === null) continue;
    url.searchParams.set(param.name, String(value));
  }
}

function headerValue(name, value) {
  const text = String(value);
  if (BAD_HEADER.test(text)) throw new TypeError(`header ${name} contains a forbidden character`);
  return text;
}

function applyHeaders(headers, op, input) {
  for (const param of op.params ?? []) {
    if (param.in !== 'header') continue;
    const value = input[param.name];
    if (value === undefined || value === null) continue;
    headers.set(param.name, headerValue(param.name, value));
  }
  if (input.cartToken !== undefined) headers.set('x-cart-token', headerValue('X-Cart-Token', input.cartToken));
  if (input.idempotencyKey !== undefined) {
    headers.set('idempotency-key', headerValue('Idempotency-Key', input.idempotencyKey));
  }
  if (input.customerSession !== undefined) {
    const token = headerValue('customerSession', input.customerSession);
    headers.set('cookie', `sf_sid=${token}`);
  }
}

async function readBody(response) {
  const type = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (text === '') return null;
  if (type.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text.slice(0, 4096) };
    }
  }
  return { raw: text.slice(0, 4096) };
}

function errorOf(parsed, status) {
  const error = parsed && typeof parsed === 'object' ? parsed.error : undefined;
  if (error && typeof error === 'object' && typeof error.code === 'string' && typeof error.message === 'string') {
    return error;
  }
  return { code: 'internal_error', message: 'unexpected answer', details: { status } };
}

export function readSessionToken(headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const line of list) {
    const match = String(line).match(/(?:^|;\s*)sf_sid=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

export function createCaller({ baseUrl, publishableKey, origin, fetch: fetchImpl = globalThis.fetch, operations }) {
  const base = parseBase(baseUrl);
  if (typeof publishableKey !== 'string' || publishableKey === '') {
    throw new TypeError('publishableKey is required');
  }
  const table = new Map(Object.entries(operations));
  return async function invoke(operationId, input = {}, init = {}) {
    const op = table.get(operationId);
    if (op === undefined) throw new TypeError(`unknown operation ${operationId}`);
    const url = new URL(buildPath(op, input).replace(/^\//, ''), base);
    applyQuery(url, op, input);
    const headers = new Headers({
      accept: 'application/json',
      'x-publishable-key': publishableKey,
    });
    if (origin !== undefined) headers.set('origin', origin);
    applyHeaders(headers, op, input);
    let body;
    if (op.body) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(input.body ?? {});
    }
    let response;
    try {
      response = await fetchImpl(url, {
        method: op.method,
        headers,
        body,
        redirect: 'manual',
        signal: init.signal,
      });
    } catch (cause) {
      throw new StorefrontNetworkError(`request to ${op.method} ${op.path} failed`, { cause });
    }
    const parsed = await readBody(response);
    const status = response.status;
    if (status >= 200 && status < 400) return { ok: true, status, body: parsed, headers: response.headers };
    return { ok: false, status, error: errorOf(parsed, status), headers: response.headers };
  };
}

export { parseBase };
