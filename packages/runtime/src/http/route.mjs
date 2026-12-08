// A route is plain data: its own access policy, input schemas and stages. This module imports nothing, so the route
const ROUTE = Symbol.for('runtime.route');
export const STAGES = Object.freeze(['setup', 'system', 'commerce']);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const SEGMENT = /^(?:[A-Za-z0-9._~-]{1,64}|:[a-z][A-Za-z0-9_]{0,31})$/;
const PERMISSION = /^[a-z][a-z0-9_-]{0,63}:[a-z][a-z0-9_-]{0,63}$/;
const PUBLIC_REASON = /^(?:setup|sign-in|health|webhook|static): .{8,200}$/;
export const isRoute = (value) => typeof value === 'object' && value !== null && value[ROUTE] === true;

function normalizePolicy(policy, id) {
  if (policy === undefined || policy === null) return null;
  const keys = typeof policy === 'object' && !Array.isArray(policy) ? Object.keys(policy) : [];
  if (keys.length === 1 && PERMISSION.test(policy.permission)) return Object.freeze({ permission: policy.permission });
  if (keys.length === 1 && policy.authenticated === true) return Object.freeze({ authenticated: true });
  if (keys.length === 1 && policy.publishable === true) return Object.freeze({ publishable: true });
  if (keys.length === 1 && policy.customer === true) return Object.freeze({ customer: true });
  if (keys.length === 2 && policy.public === true && PUBLIC_REASON.test(policy.reason)) {
    return Object.freeze({ public: true, reason: policy.reason });
  }
  throw new TypeError(
    `${id}: policy must be { permission }, { authenticated: true }, { publishable: true }, { customer: true } or { public: true, reason: 'setup|sign-in|health|webhook|static: text' }`,
  );
}

function closed(schema, where) {
  if (!(schema?.type === 'object' && 'additionalProperties' in schema && schema.additionalProperties !== true)) {
    throw new TypeError(
      `${where}: must be an object schema that states additionalProperties and does not allow extras`,
    );
  }
  return schema;
}

export function defineRoute(definition) {
  const {
    method,
    path,
    stages,
    policy,
    schema = {},
    handler,
    idempotency,
    maxBodyBytes,
    bodyMode = 'schema',
    coerceQuery = false,
    scope,
    scoped,
    prepare,
    authenticate,
    gateExempt,
    rateLimit,
    embed,
    credentials,
    publicFields,
  } = definition ?? {};
  const id = `${String(method)} ${String(path)}`;
  const bad = (why) => new TypeError(`${id}: ${why}`);
  if (gateExempt !== undefined && typeof gateExempt !== 'boolean') throw bad('gateExempt must be a boolean');
  if (scoped !== undefined && typeof scoped !== 'boolean') throw bad('scoped must be a boolean');
  if (prepare !== undefined && typeof prepare !== 'function') throw bad('prepare must be a function');
  if (!METHODS.includes(method)) throw bad(`method must be one of ${METHODS.join(', ')}`);
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    (path !== '/' &&
      !path
        .slice(1)
        .split('/')
        .every((p) => SEGMENT.test(p)))
  ) {
    throw bad('path must be a template of plain segments and :name parameters');
  }
  const names = path
    .split('/')
    .filter((p) => p.startsWith(':'))
    .map((p) => p.slice(1));
  if (new Set(names).size !== names.length) throw bad('a parameter name is used twice');
  if (
    !Array.isArray(stages) ||
    !stages.length ||
    new Set(stages).size !== stages.length ||
    !stages.every((s) => STAGES.includes(s))
  ) {
    throw bad(`stages must be a non-empty list of ${STAGES.join(', ')}`);
  }
  if (typeof handler !== 'function') throw bad('handler must be a function');
  const mode = idempotency ?? (method === 'GET' || method === 'OPTIONS' ? 'none' : 'optional');
  if (
    !['required', 'optional', 'none'].includes(mode) ||
    (mode !== 'none' && (method === 'GET' || method === 'OPTIONS'))
  ) {
    throw bad('idempotency must be required, optional or none, and only mutating methods accept the header');
  }
  const params = schema.params ?? {
    type: 'object',
    additionalProperties: false,
    ...(names.length ? { required: names } : {}),
    properties: Object.fromEntries(names.map((n) => [n, { type: 'string', minLength: 1, maxLength: 200 }])),
  };
  const query = schema.query ?? { type: 'object', additionalProperties: false, properties: {} };
  closed(params, `${id} params`);
  closed(query, `${id} query`);
  if (schema.body !== undefined) closed(schema.body, `${id} body`);
  if (!['schema', 'json', 'raw', 'stream'].includes(bodyMode))
    throw bad('bodyMode must be schema, json, raw or stream');
  if (bodyMode === 'stream') {
    if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1)
      throw bad('a stream route needs an integer maxBodyBytes of 1 or more');
    if (method === 'GET' || method === 'OPTIONS') throw bad('a stream route needs a method that carries a body');
    // The layer hashes the body for replay protection, and a stream has no body to hash.
    if (mode !== 'none') throw bad('a stream route must set idempotency to none');
  }
  if (bodyMode !== 'schema' && schema.body !== undefined)
    throw bad('a route with bodyMode json, raw or stream cannot also declare a body schema');

  const normalizedPolicy = normalizePolicy(policy, id);
  const publishable = normalizedPolicy?.publishable === true;
  const customer = normalizedPolicy?.customer === true;
  const gated = publishable || customer;
  if (embed !== undefined && typeof embed !== 'boolean') throw bad('embed must be a boolean');
  if (embed === true && !(publishable && method === 'GET'))
    throw bad('embed is only allowed on a publishable GET route');
  if (credentials !== undefined && typeof credentials !== 'boolean') throw bad('credentials must be a boolean');
  if (credentials === true && !gated) throw bad('credentials is only allowed on a publishable or customer route');
  if (publicFields !== undefined && !gated)
    throw bad('publicFields is only allowed on a publishable or customer route');
  if (gated) {
    if (bodyMode === 'raw') throw bad('a publishable or customer route cannot use bodyMode raw');
    // An embed route returns bytes, so it has no JSON to filter. Every other gated route filters its answer.
    if (publicFields === undefined ? embed !== true : typeof publicFields !== 'function')
      throw bad('a publishable or customer route needs a publicFields filter function');
  }

  let frozenRateLimit;
  if (rateLimit !== undefined) {
    if (gated && typeof rateLimit === 'number') {
      if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 10_000) {
        throw bad('rateLimit must be an integer from 1 to 10000');
      }
      frozenRateLimit = Object.freeze({ capacity: rateLimit, per_second: rateLimit });
    } else if (
      rateLimit === null ||
      typeof rateLimit !== 'object' ||
      !Number.isInteger(rateLimit.capacity) ||
      rateLimit.capacity < 1 ||
      rateLimit.capacity > 10_000 ||
      !Number.isInteger(rateLimit.per_second) ||
      rateLimit.per_second < 1 ||
      rateLimit.per_second > (gated ? 10_000 : 1000)
    ) {
      throw bad(
        gated
          ? 'rateLimit must be an integer 1..10000 or { capacity: 1..10000, per_second: 1..10000 }'
          : 'rateLimit must be { capacity: 1..10000, per_second: 1..1000 }',
      );
    } else {
      frozenRateLimit = Object.freeze({ capacity: rateLimit.capacity, per_second: rateLimit.per_second });
    }
  }

  for (const n of names) if (!(n in (params.properties ?? {}))) throw bad(`the params schema does not describe :${n}`);
  return Object.freeze({
    [ROUTE]: true,
    id,
    method,
    path,
    stages: Object.freeze([...stages]),
    policy: normalizedPolicy,
    embed: embed === true,
    credentials: customer || credentials === true,
    publicFields,
    schema: Object.freeze({ params, query, body: schema.body }),
    handler,
    idempotency: mode,
    bodyMode,
    maxBodyBytes,
    coerceQuery: coerceQuery === true,
    scope,
    scoped: scoped === true,
    prepare,
    authenticate,
    gateExempt: gateExempt === true,
    rateLimit: frozenRateLimit,
  });
}
