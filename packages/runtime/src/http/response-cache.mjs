// Response cache for publishable GET routes. Keys always carry tenant and store; entries expire by TTL and by event.
import { createHash } from 'node:crypto';
import { CACHE_STATUS_HEADER } from './publishable.mjs';

function sortedQuery(query) {
  return Object.entries(query ?? {})
    .map(([key, value]) => [key, String(Array.isArray(value) ? value[0] : value)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}

function resolvePath(template, params = {}) {
  return String(template).replace(/:([A-Za-z0-9_]+)/g, (_, key) => encodeURIComponent(String(params[key] ?? '')));
}

export function cachePrefix({ tenant, store, plugin, route }) {
  return `rm:${tenant}:${store}:${plugin}:${route}:`;
}

export function cacheKey({ tenant, store, plugin, route, method, path, query }) {
  const digest = createHash('sha256')
    .update(`${method}\n${path}\n${sortedQuery(query)}`)
    .digest('hex');
  return `${cachePrefix({ tenant, store, plugin, route })}${digest}`;
}

function headerMap(headers) {
  return Object.fromEntries(Object.entries(headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
}

function hasCredentials(headers) {
  const map = headerMap(headers);
  return (
    (typeof map.authorization === 'string' && map.authorization.length > 0) ||
    (typeof map.cookie === 'string' && map.cookie.length > 0)
  );
}

function withCacheHeader(result, value) {
  return {
    ...result,
    headers: { ...(result.headers ?? {}), [CACHE_STATUS_HEADER]: value },
  };
}

/**
 * @param {{
 *   cache: { get: Function, set: Function, clear: Function },
 *   clock?: () => number,
 * }} options
 */
export function createResponseCache({ cache, clock = () => Date.now() } = {}) {
  if (cache === undefined || cache === null) throw new TypeError('createResponseCache needs a cache');
  /** @type {Map<string, Array<{ plugin: string, route: string }>>} */
  const byEvent = new Map();
  /** @type {Map<string, Promise<{ status: number, headers: Record<string, string>, body: unknown }>>} */
  const flights = new Map();

  function register({ plugin, route, invalidated_by }) {
    for (const event of invalidated_by ?? []) {
      let list = byEvent.get(event);
      if (list === undefined) {
        list = [];
        byEvent.set(event, list);
      }
      if (!list.some((item) => item.plugin === plugin && item.route === route)) {
        list.push({ plugin, route });
      }
    }
  }

  async function handleEvent(name, scope) {
    const tenant = scope?.tenant;
    const store = scope?.store;
    if (typeof tenant !== 'string' || typeof store !== 'string') return { cleared: 0 };
    const targets = byEvent.get(name) ?? [];
    let cleared = 0;
    for (const { plugin, route } of targets) {
      const out = await cache.clear({ prefix: cachePrefix({ tenant, store, plugin, route }) });
      cleared += out?.removed ?? 0;
    }
    return { cleared };
  }

  function wrap(handler, { plugin, route, path, ttl_seconds, invalidated_by }) {
    if (typeof handler !== 'function') throw new TypeError('wrap needs a handler function');
    if (!Number.isInteger(ttl_seconds) || ttl_seconds < 1 || ttl_seconds > 3600) {
      throw new TypeError('ttl_seconds must be an integer from 1 to 3600');
    }
    register({ plugin, route, invalidated_by });
    const template = path ?? '';

    return async (ctx) => {
      if (hasCredentials(ctx.headers)) return handler(ctx);
      const tenant = ctx.tenant;
      const store = ctx.store;
      if (typeof tenant !== 'string' || typeof store !== 'string') return handler(ctx);

      const concrete = resolvePath(template || ctx.route, ctx.params);
      const key = cacheKey({
        tenant,
        store,
        plugin,
        route,
        method: ctx.method,
        path: concrete,
        query: ctx.query,
      });

      const cached = await cache.get({ key });
      if (cached.found) return withCacheHeader(cached.value, 'hit');

      const existing = flights.get(key);
      if (existing !== undefined) {
        const shared = await existing;
        return withCacheHeader(shared, 'miss');
      }

      const flight = (async () => {
        const result = await handler(ctx);
        if (result?.status === 200) {
          await cache.set({
            key,
            value: { status: result.status, headers: { ...(result.headers ?? {}) }, body: result.body ?? null },
            ttl_seconds,
          });
        }
        return result;
      })();
      flights.set(key, flight);
      try {
        const result = await flight;
        return withCacheHeader(result, 'miss');
      } finally {
        flights.delete(key);
      }
    };
  }

  return Object.freeze({
    wrap,
    register,
    handleEvent,
    events: () => [...byEvent.keys()],
    clock,
  });
}
