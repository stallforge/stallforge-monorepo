// Credentialed CORS and cookie CSRF for operator-listed admin origins.
import { SESSION_COOKIE } from '../auth/cookies.mjs';
import { evaluate } from '../http/admin-origin.mjs';
import { HttpError } from '../http/errors.mjs';
import { normalizeOrigin } from '../http/publishable.mjs';

function headerMap(request) {
  const out = Object.create(null);
  for (const [name, value] of request.headers.entries()) {
    out[name.toLowerCase()] = value;
  }
  return out;
}

function hasCookie(headers) {
  const cookie = headers.cookie;
  if (typeof cookie !== 'string' || cookie === '') return false;
  return cookie.split(';').some((part) => part.trim().startsWith(`${SESSION_COOKIE}=`));
}

function ownOrigin(config, request) {
  if (typeof config?.publicUrl === 'string' && config.publicUrl !== '') {
    try {
      const url = new URL(config.publicUrl);
      return normalizeOrigin(`${url.protocol}//${url.host}`);
    } catch {
      // fall through to the request URL
    }
  }
  try {
    const url = new URL(request.url);
    return normalizeOrigin(`${url.protocol}//${url.host}`);
  } catch {
    return null;
  }
}

function withHeaders(response, extra) {
  if (!extra || Object.keys(extra).length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(extra)) {
    if (name.toLowerCase() === 'access-control-allow-origin' && headers.has('access-control-allow-origin')) {
      // Never overwrite a publishable/storefront CORS header already set by the handler.
      continue;
    }
    headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

export function createEdge(get) {
  return async function originEdge(request, env, next) {
    const { config } = get();
    const headers = headerMap(request);
    const origin = headers.origin;
    const decision = evaluate({
      method: request.method,
      origin,
      requestOrigin: ownOrigin(config, request),
      hasAuthorization: typeof headers.authorization === 'string' && headers.authorization !== '',
      hasCookie: hasCookie(headers),
      hasAdminHeader: typeof headers['x-admin-request'] === 'string' && headers['x-admin-request'] !== '',
      allowed: config?.adminOrigins ?? [],
    });

    if (decision.kind === 'refuse') {
      throw new HttpError('forbidden', 'You may not do this.');
    }
    if (decision.kind === 'preflight') {
      return new Response(null, { status: 204, headers: decision.headers });
    }
    const response = await next(request, env);
    if (decision.kind === 'cors') return withHeaders(response, decision.headers);
    return response;
  };
}
