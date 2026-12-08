import type { CspExtra } from './csp.ts';

export const DIRECTIVES = ['script_src', 'frame_src', 'connect_src', 'img_src', 'style_src', 'font_src'] as const;
export type Directive = (typeof DIRECTIVES)[number];
export type Origins = Record<Directive, string[]>;
export type OriginsResult = { ok: true; origins: Origins } | { ok: false };

const HOST_ORIGIN = /^https:\/\/[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/;
const CAP = 100;
const SUCCESS_TTL_MS = 60_000;
const FAILURE_TTL_MS = 5_000;

/** Returns the value when it is an exact lower-case https origin (no path, query, user info or wildcard), else null. */
export function cleanOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 255 || !HOST_ORIGIN.test(value)) return null;
  try {
    const url = new URL(value);
    return url.origin === value && url.username === '' && url.password === '' ? value : null;
  } catch {
    return null;
  }
}

function shapeOf(body: unknown): Origins | null {
  const combined = (body as { combined?: Record<string, unknown> } | null)?.combined;
  if (combined === null || typeof combined !== 'object') return null;
  const out = {} as Origins;
  for (const name of DIRECTIVES) {
    const list = combined[name];
    if (!Array.isArray(list)) return null;
    const cleaned = list.map(cleanOrigin);
    if (cleaned.some((value) => value === null)) return null;
    out[name] = cleaned as string[];
  }
  return out;
}

type Cached = { at: number; result: OriginsResult };
const cache = new WeakMap<object, Cached>();

export async function loadPaymentOrigins(
  client: { getPaymentOrigins(input: Record<string, never>): Promise<{ ok: boolean; body?: unknown }> },
  now: () => number = Date.now,
): Promise<OriginsResult> {
  const held = cache.get(client);
  if (held !== undefined && now() - held.at < (held.result.ok ? SUCCESS_TTL_MS : FAILURE_TTL_MS)) {
    return held.result;
  }
  let result: OriginsResult = { ok: false };
  try {
    const answer = await client.getPaymentOrigins({});
    const origins = answer.ok ? shapeOf(answer.body) : null;
    if (origins !== null) result = { ok: true, origins };
  } catch {
    // A network failure is a failure result, never a thrown error.
  }
  cache.set(client, { at: now(), result });
  return result;
}

/** The `extra` argument for buildCsp, or null when the origins are not usable (the page then blocks payment). */
export function checkoutCsp(base: CspExtra | null, result: OriginsResult): CspExtra | null {
  if (!result.ok) return null;
  const extra: CspExtra = { ...(base ?? {}) };
  for (const name of DIRECTIVES) {
    const key = name.replace('_', '-') as keyof CspExtra;
    const merged = [...new Set([...(extra[key] ?? []), ...result.origins[name]])].slice(0, CAP);
    if (merged.length > 0) extra[key] = merged;
  }
  return extra;
}
