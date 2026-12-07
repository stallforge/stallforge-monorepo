// What every host implements, and the limits both hosts read. The fake host in this package and the real kernel
// host follow this contract, and the conformance suite checks that they do.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };

export { createGuard } from './guard.mjs';
export { HOST_LIMITS, resolveLimits } from './limits.mjs';

export const INSTANCE_METHODS = Object.freeze([
  'load',
  'unload',
  'callHandler',
  'callRoute',
  'deliverWebhook',
  'emitExternal',
  'runJob',
  'audit',
  'emitted',
  'setSetting',
  'setSecret',
  'state',
  'close',
]);

const STATUS = new Map(errorCodes.codes.map((entry) => [entry.code, entry.status]));
const ROUTE_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const ROUTE_KEYS = ['method', 'path', 'params', 'query', 'headers', 'body', 'actor'];
const ACTOR_KEYS = ['type', 'id', 'session_id'];
const fail = (code, message) => Object.assign(new Error(message), { code });

export function assertAdapter(adapter) {
  if (!adapter || typeof adapter.name !== 'string' || typeof adapter.create !== 'function')
    throw new TypeError('a host adapter is { name: string, create(options) }');
  return adapter;
}

export function assertInstance(instance) {
  const missing = INSTANCE_METHODS.filter((name) => typeof instance?.[name] !== 'function');
  if (missing.length > 0) throw new TypeError(`the host instance lacks: ${missing.join(', ')}`);
  return instance;
}

export function lowerHeaders(headers = {}) {
  const out = {};
  for (const [name, value] of Object.entries(headers ?? {})) out[name.toLowerCase()] = String(value);
  return out;
}

// Returns the path parameters when path fits the template (:name segments), otherwise null.
export function matchRoute(template, path) {
  const want = template.split('/');
  const got = path.split('/');
  if (want.length !== got.length) return null;
  const params = {};
  for (let i = 0; i < want.length; i += 1) {
    if (want[i].startsWith(':')) {
      let value;
      try {
        value = decodeURIComponent(got[i]);
      } catch {
        return null;
      }
      if (value === '') return null;
      params[want[i].slice(1)] = value;
    } else if (want[i] !== got[i]) {
      return null;
    }
  }
  return params;
}

function normalizeActor(actor) {
  if (actor === undefined) return undefined;
  if (actor === null || typeof actor !== 'object' || Array.isArray(actor))
    throw fail('bad_input', 'route request actor must be an object');
  for (const key of Object.keys(actor)) {
    if (!ACTOR_KEYS.includes(key)) throw fail('bad_input', `unknown actor field "${key}"`);
  }
  if (actor.type !== 'customer') throw fail('bad_input', 'actor.type must be "customer"');
  if (typeof actor.id !== 'string' || actor.id.length < 1 || actor.id.length > 200)
    throw fail('bad_input', 'actor.id must be a string of 1 to 200 characters');
  if (
    actor.session_id !== undefined &&
    (typeof actor.session_id !== 'string' || actor.session_id.length < 1 || actor.session_id.length > 200)
  ) {
    throw fail('bad_input', 'actor.session_id must be a string of 1 to 200 characters');
  }
  return {
    type: 'customer',
    id: actor.id,
    ...(actor.session_id !== undefined ? { session_id: actor.session_id } : {}),
  };
}

export function normalizeRouteRequest(request) {
  if (request === null || typeof request !== 'object' || Array.isArray(request))
    throw fail('bad_input', 'a route request is an object');
  for (const key of Object.keys(request))
    if (!ROUTE_KEYS.includes(key)) throw fail('bad_input', `unknown route request field "${key}"`);
  const method = String(request.method ?? 'GET').toUpperCase();
  if (!ROUTE_METHODS.has(method)) throw fail('bad_input', `method ${method} is not supported`);
  if (typeof request.path !== 'string' || !request.path.startsWith('/') || request.path.length > 200)
    throw fail('bad_input', 'path must be a string that starts with / and has at most 200 characters');
  const actor = normalizeActor(request.actor);
  return {
    method,
    path: request.path,
    params: { ...(request.params ?? {}) },
    query: { ...(request.query ?? {}) },
    headers: lowerHeaders(request.headers),
    body: request.body === undefined ? null : request.body,
    ...(actor !== undefined ? { actor } : {}),
  };
}

export function normalizeRouteAnswer(answer) {
  const good =
    answer !== null &&
    typeof answer === 'object' &&
    Number.isInteger(answer.status) &&
    answer.status >= 100 &&
    answer.status <= 599;
  if (!good)
    throw fail('handler_failed', 'a route handler must return an object with an integer status from 100 to 599');
  return {
    status: answer.status,
    headers: lowerHeaders(answer.headers ?? {}),
    body: answer.body === undefined ? null : answer.body,
  };
}

// The answer of a route that failed: the status of the code and the error envelope.
export function errorAnswer(error) {
  const code = typeof error?.code === 'string' && STATUS.has(error.code) ? error.code : 'internal_error';
  return {
    status: STATUS.get(code),
    headers: {},
    body: { error: { code, message: String(error?.message ?? error), details: error?.details ?? null } },
  };
}
