// In-memory reference of the idempotency protocol in specs/idempotency.md.
import crypto from 'node:crypto';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const REPLAY_HEADER = 'Idempotent-Replayed';
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_IN_FLIGHT_TIMEOUT_MS = 5 * 60 * 1000;
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

// JSON with sorted keys. Refuses values that JSON cannot carry exactly.
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('number is not finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object' && value !== undefined) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`${typeof value} cannot be part of a request body`);
}

export function requestHash(body) {
  return crypto
    .createHash('sha256')
    .update(canonicalJson(body ?? null))
    .digest('hex');
}

// The header value is 1 to 255 visible ASCII characters.
export function checkKey(value) {
  if (value === undefined || value === null || value === '') {
    return { ok: false, code: 'idempotency_key_missing', status: 400 };
  }
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) return { ok: false, code: 'bad_input', status: 400 };
  return { ok: true };
}

export function scopeId({ tenant, store, caller, route }, key) {
  for (const [name, part] of Object.entries({ tenant, store, caller, route })) {
    if (typeof part !== 'string' || part === '') throw new TypeError(`scope part ${name} is required`);
  }
  return JSON.stringify([tenant, store, caller, route, key]);
}

export function createIdempotencyStore({
  now = () => Date.now(),
  ttlMs = DEFAULT_TTL_MS,
  inFlightTimeoutMs = DEFAULT_IN_FLIGHT_TIMEOUT_MS,
  retryAfterSeconds = 1,
} = {}) {
  const entries = new Map();

  function live(id) {
    const entry = entries.get(id);
    if (!entry) return undefined;
    const expired = entry.state === 'completed' ? now() >= entry.expires : now() - entry.started >= inFlightTimeoutMs;
    if (expired) {
      entries.delete(id);
      return undefined;
    }
    return entry;
  }

  return {
    // Returns { kind: 'proceed' | 'replay' | 'in_flight' | 'reuse' }.
    begin({ scope, key, hash }) {
      const id = scopeId(scope, key);
      const entry = live(id);
      if (!entry) {
        entries.set(id, { state: 'in_flight', hash, started: now(), expires: 0, response: null });
        return { kind: 'proceed' };
      }
      if (entry.hash !== hash) {
        return { kind: 'reuse', status: 422, code: 'idempotency_key_reuse', headers: {} };
      }
      if (entry.state === 'in_flight') {
        return {
          kind: 'in_flight',
          status: 409,
          code: 'idempotency_in_flight',
          headers: { 'Retry-After': String(retryAfterSeconds) },
        };
      }
      return { kind: 'replay', response: structuredClone(entry.response), headers: { [REPLAY_HEADER]: 'true' } };
    },
    // Stores the response for replay. A status of 500 or more is not stored and the key is released.
    complete({ scope, key, response }) {
      const id = scopeId(scope, key);
      const entry = live(id);
      if (entry?.state !== 'in_flight') throw new Error('complete called without a request in flight');
      if (response.status >= 500) {
        entries.delete(id);
        return { stored: false };
      }
      entry.state = 'completed';
      entry.response = structuredClone(response);
      entry.expires = now() + ttlMs;
      return { stored: true };
    },
    // Releases an in-flight key, for example when the handler crashed before it could answer.
    abandon({ scope, key }) {
      entries.delete(scopeId(scope, key));
    },
    size() {
      return entries.size;
    },
  };
}
