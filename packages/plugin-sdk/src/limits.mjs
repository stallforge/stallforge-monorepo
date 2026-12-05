// The limits both hosts read. A test or an operator may lower them for one host; a manifest never can.
export const HOST_LIMITS = Object.freeze({ timeoutMs: 5000, blockMs: 250, breakerThreshold: 5, disposeMs: 10_000 });

export function resolveLimits(partial = {}) {
  const merged = { ...HOST_LIMITS };
  for (const [key, value] of Object.entries(partial ?? {})) {
    if (!Object.hasOwn(HOST_LIMITS, key)) throw new TypeError(`unknown limit "${key}"`);
    if (!Number.isInteger(value) || value < 1) throw new TypeError(`limit "${key}" must be a positive integer`);
    merged[key] = value;
  }
  return Object.freeze(merged);
}
