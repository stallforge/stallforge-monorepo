// Publishable gate: a browser storefront reaches selected routes with a key and an exact Origin match.
// Denials share one 403 body. The key is read only from X-Publishable-Key and is never logged.

import { resolveStore as defaultResolveStore } from '../tenancy/store-resolve.mjs';
import { HttpError } from './errors.mjs';

export const PUBLISHABLE_KEY_HEADER = 'x-publishable-key';
export const FORBIDDEN_MESSAGE = 'You may not do this.';
/** Set by the response cache on publishable GET routes that declare `cache`. */
export const CACHE_STATUS_HEADER = 'x-cache';
const ALLOW_HEADERS = 'Content-Type, X-Publishable-Key, Idempotency-Key, Authorization';
const ORIGIN_SHAPE = /^(https?):\/\/([^/?#]+)$/i;

function refuse() {
  throw new HttpError('forbidden', FORBIDDEN_MESSAGE);
}

function headerMap(headers) {
  const out = Object.create(null);
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (typeof name === 'string' && value !== undefined && value !== null) out[name.toLowerCase()] = String(value);
  }
  return out;
}

/** Lower-case scheme and host; refuse paths, queries, fragments, `null` and empty values. */
export function normalizeOrigin(origin) {
  if (typeof origin !== 'string' || origin.length === 0 || origin === 'null') return null;
  const match = ORIGIN_SHAPE.exec(origin.trim());
  if (match === null) return null;
  const scheme = match[1].toLowerCase();
  const host = match[2].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  if (host.length === 0 || host.length > 255) return null;
  return `${scheme}://${host}`;
}

function originAllowed(requestOrigin, allowedOrigins) {
  const want = normalizeOrigin(requestOrigin);
  if (want === null) return false;
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) return false;
  return allowedOrigins.some((entry) => normalizeOrigin(entry) === want);
}

function routeAllowed(routeKey, allowedRoutes) {
  if (!Array.isArray(allowedRoutes) || allowedRoutes.length === 0) return true;
  return typeof routeKey === 'string' && allowedRoutes.includes(routeKey);
}

function corsSuccess(origin, credentials = false) {
  return Object.freeze({
    'access-control-allow-origin': origin,
    vary: 'Origin',
    ...(credentials === true ? { 'access-control-allow-credentials': 'true' } : {}),
  });
}

function preflightSuccess(origin, allowMethods, credentials = false) {
  const methods = Array.isArray(allowMethods) && allowMethods.length > 0 ? allowMethods : ['GET'];
  return Object.freeze({
    ...corsSuccess(origin, credentials),
    'access-control-allow-methods': methods.join(', '),
    'access-control-allow-headers': ALLOW_HEADERS,
  });
}

/**
 * @param {{
 *   store: { get(sql: string, params: unknown[]): Promise<Record<string, any> | null> },
 *   resolveStore?: typeof defaultResolveStore,
 *   limiter?: { check(input: object): { allowed: boolean, retryAfterSeconds: number } } | null,
 *   bindScope?: ((scope: { tenant: string, store: string }, fn: () => any) => any) | null,
 * }} [options]
 */
export function createPublishableGate({
  store,
  resolveStore = defaultResolveStore,
  limiter = null,
  bindScope = null,
} = {}) {
  if (store === undefined || store === null) throw new TypeError('createPublishableGate needs a store');

  async function admit({ method, headers = {}, host = null, routeKey, embed = false, credentials = false } = {}) {
    const hdr = headerMap(headers);

    if (embed === true) {
      if (method !== 'GET') refuse();
      const found = await resolveStore(store, { host });
      if (found === null) refuse();
      return Object.freeze({
        tenant: found.tenant,
        store: found.store,
        keyId: found.keyId,
        via: found.via,
        headers: Object.freeze({}),
      });
    }

    // A missing header must not fall back to the host map.
    if (!Object.hasOwn(hdr, PUBLISHABLE_KEY_HEADER)) refuse();
    const key = hdr[PUBLISHABLE_KEY_HEADER];
    const found = await resolveStore(store, { key });
    if (found === null) refuse();
    if (!originAllowed(hdr.origin, found.allowedOrigins ?? [])) refuse();
    if (!routeAllowed(routeKey, found.allowedRoutes ?? [])) refuse();

    const requestOrigin = hdr.origin;
    return Object.freeze({
      tenant: found.tenant,
      store: found.store,
      keyId: found.keyId,
      via: found.via,
      headers: corsSuccess(requestOrigin, credentials),
    });
  }

  async function preflight({ headers = {}, routeKey, allowMethods = ['GET'], credentials = false } = {}) {
    // Same key and origin rules as a real call; the answer is empty with CORS headers.
    const admitted = await admit({ method: 'GET', headers, routeKey, embed: false, credentials });
    const origin = headerMap(headers).origin;
    return Object.freeze({
      status: 204,
      headers: preflightSuccess(origin, allowMethods, credentials),
      tenant: admitted.tenant,
      store: admitted.store,
    });
  }

  async function prepare(ctx, { routeKey, embed = false, credentials = false, rateLimit, idempotency } = {}) {
    const host = ctx.host ?? headerMap(ctx.headers).host ?? null;
    const admitted = await admit({
      method: ctx.method,
      headers: ctx.headers,
      host,
      routeKey,
      embed,
      credentials,
    });
    if (limiter !== null && embed !== true) {
      const frozenRate =
        rateLimit === undefined || rateLimit === null
          ? undefined
          : typeof rateLimit === 'number'
            ? { capacity: rateLimit, per_second: rateLimit }
            : rateLimit;
      const verdict = limiter.check({
        route: { id: routeKey, rateLimit: frozenRate, idempotency },
        ip: ctx.ip ?? null,
        scope: { tenant: admitted.tenant, store: admitted.store },
        keyId: admitted.keyId ?? admitted.via,
      });
      if (!verdict.allowed) {
        throw new HttpError('rate_limited', 'Too many requests.', {
          headers: { 'retry-after': String(verdict.retryAfterSeconds) },
        });
      }
    }
    return Object.freeze({
      tenant: admitted.tenant,
      store: admitted.store,
      headers: admitted.headers,
      publishable: Object.freeze({ keyId: admitted.keyId ?? null, via: admitted.via }),
      bindScope,
    });
  }

  function wrap(handler, { routeKey, embed = false, credentials = false, rateLimit, idempotency } = {}) {
    if (typeof handler !== 'function') throw new TypeError('wrap needs a handler function');
    return async (ctx) => {
      const prepared = await prepare(ctx, { routeKey, embed, credentials, rateLimit, idempotency });
      const next = Object.freeze({
        ...ctx,
        tenant: prepared.tenant,
        store: prepared.store,
        publishable: prepared.publishable,
      });
      const finish = async () => {
        const result = await handler(next);
        if (result === undefined || result === null) {
          return Object.freeze({ status: 204, headers: { ...prepared.headers } });
        }
        return {
          ...result,
          headers: { ...(result.headers ?? {}), ...prepared.headers },
        };
      };
      if (typeof bindScope === 'function') {
        return bindScope({ tenant: prepared.tenant, store: prepared.store }, finish);
      }
      return finish();
    };
  }

  return Object.freeze({ admit, preflight, prepare, wrap });
}
