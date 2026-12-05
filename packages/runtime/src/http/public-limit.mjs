// Per-process token bucket for public routes, keyed by tenant, store and client; plus the client address resolver.
import net from 'node:net';
import { PLATFORM_SCOPE } from '../tenancy/scope.mjs';

export const DEFAULT_LIMIT = Object.freeze({ capacity: 60, perSecond: 10 });

export function createPublicLimiter({
  capacity = DEFAULT_LIMIT.capacity,
  perSecond = DEFAULT_LIMIT.perSecond,
  maxKeys = 50_000,
  clock = () => Date.now(),
} = {}) {
  const buckets = new Map(); // insertion order is least recently used first

  function take(key, limit = {}) {
    const cap = limit.capacity ?? capacity;
    const rate = limit.per_second ?? perSecond;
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
    check({ route, ip, scope }) {
      const where = scope ?? PLATFORM_SCOPE;
      const own = route?.rateLimit === undefined ? '' : `:${route.id}`;
      return take(`${where.tenant}:${where.store}:${ip ?? 'unknown'}${own}`, route?.rateLimit);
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
