// Per-process token bucket for public and publishable routes, keyed by tenant, store, key and client IP.
import net from 'node:net';
import { PLATFORM_SCOPE } from '../tenancy/scope.mjs';

export const DEFAULT_LIMIT = Object.freeze({ capacity: 60, perSecond: 10 });
export const PUBLISHABLE_DEFAULT = Object.freeze({ capacity: 10, per_second: 10 });
export const PUBLISHABLE_STRICT = Object.freeze({ capacity: 1, per_second: 1 });

/** Bucket name for a limiter dimension. Always includes tenant and store. */
export function limitBucketKey({ tenant, store, kind, id, routeId = '' }) {
  const where = `${tenant ?? PLATFORM_SCOPE.tenant}:${store ?? PLATFORM_SCOPE.store}`;
  const own = routeId ? `:${routeId}` : '';
  return `${where}:${kind}:${id ?? 'unknown'}${own}`;
}

function publishableLimit(route) {
  if (route?.rateLimit !== undefined && route?.rateLimit !== null) {
    const per =
      typeof route.rateLimit === 'number' ? route.rateLimit : (route.rateLimit.per_second ?? route.rateLimit.perSecond);
    if (Number.isInteger(per) && per >= 1) return { capacity: per, per_second: per };
  }
  if (route?.idempotency === 'required') return { ...PUBLISHABLE_STRICT };
  return { ...PUBLISHABLE_DEFAULT };
}

export function createPublicLimiter({
  capacity = DEFAULT_LIMIT.capacity,
  perSecond = DEFAULT_LIMIT.perSecond,
  maxKeys = 50_000,
  clock = () => Date.now(),
} = {}) {
  const buckets = new Map(); // insertion order is least recently used first

  function take(key, limit = {}) {
    const cap = limit.capacity ?? capacity;
    const rate = limit.per_second ?? limit.perSecond ?? perSecond;
    const now = clock();
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
      bucket = { tokens: cap, at: now };
    } else {
      bucket.tokens = Math.min(cap, bucket.tokens + ((now - bucket.at) / 1000) * rate);
      bucket.at = now;
      buckets.delete(key);
    }
    buckets.set(key, bucket);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / rate)) };
  }

  return Object.freeze({
    check({ route, ip, scope, keyId } = {}) {
      const where = scope ?? PLATFORM_SCOPE;
      const tenant = where.tenant ?? where.tenant_id;
      const store = where.store ?? where.store_id;
      const publishable = keyId !== undefined && keyId !== null;
      const limit = publishable ? publishableLimit(route) : (route?.rateLimit ?? undefined);
      const own = route?.rateLimit === undefined && route?.idempotency !== 'required' ? '' : (route?.id ?? '');

      if (publishable) {
        const byKey = take(limitBucketKey({ tenant, store, kind: 'key', id: keyId, routeId: own }), limit);
        if (!byKey.allowed) return byKey;
        return take(limitBucketKey({ tenant, store, kind: 'ip', id: ip ?? 'unknown', routeId: own }), limit);
      }

      return take(limitBucketKey({ tenant, store, kind: 'ip', id: ip ?? 'unknown', routeId: own }), limit ?? {});
    },
    size: () => buckets.size,
  });
}

/** The socket address, unless the socket is a trusted proxy: then the rightmost forwarded address that is not trusted. */
export function createClientIpResolver({ trustedProxies = [] } = {}) {
  const trusted = new net.BlockList();
  for (const entry of trustedProxies) {
    const [address, bits] = String(entry).split('/');
    const family = net.isIPv6(address) ? 'ipv6' : 'ipv4';
    if (bits === undefined) trusted.addAddress(address, family);
    else trusted.addSubnet(address, Number(bits), family);
  }
  const clean = (value) =>
    typeof value === 'string' && value.startsWith('::ffff:') && net.isIPv4(value.slice(7)) ? value.slice(7) : value;
  const isTrusted = (value) => net.isIP(value) !== 0 && trusted.check(value, net.isIPv6(value) ? 'ipv6' : 'ipv4');
  return (request, env) => {
    const socket = clean(env?.incoming?.socket?.remoteAddress ?? null);
    if (socket === null || trustedProxies.length === 0 || !isTrusted(socket)) return socket;
    const hops = String(request.headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((part) => clean(part.trim()))
      .filter((part) => net.isIP(part) !== 0);
    for (let i = hops.length - 1; i >= 0; i -= 1) if (!isTrusted(hops[i])) return hops[i];
    return hops[0] ?? socket;
  };
}
