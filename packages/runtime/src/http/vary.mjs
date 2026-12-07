// Header helpers shared by the route layer, the response cache and the loader. Names compare lower case.
const GATE_TOKENS = new Set(['origin', 'x-publishable-key']);

const headerValue = (headers, name) => {
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name) return value;
  return undefined;
};

export function varyTokens(headers) {
  const raw = headerValue(headers, 'vary');
  return []
    .concat(raw ?? [])
    .flatMap((part) => String(part).split(','))
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token !== '');
}

/** Union of the Vary tokens of several header maps, first seen order, lower case. */
export function unionVary(...maps) {
  const seen = new Set();
  for (const map of maps) for (const token of varyTokens(map)) seen.add(token);
  return [...seen].join(', ');
}

/** True when an answer varies on a request header the response cache key does not include. */
export const variesOnRequest = (headers) => varyTokens(headers).some((token) => !GATE_TOKENS.has(token));

export function hasCredentials(headers) {
  const authorization = headerValue(headers, 'authorization');
  const cookie = headerValue(headers, 'cookie');
  return (
    (typeof authorization === 'string' && authorization.length > 0) || (typeof cookie === 'string' && cookie.length > 0)
  );
}
