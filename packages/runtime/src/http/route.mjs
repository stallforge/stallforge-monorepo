// A route is plain data: its own access policy, input schemas and stages. This module imports nothing, so the route
const ROUTE = Symbol.for('runtime.route');
export const STAGES = Object.freeze(['setup', 'system', 'commerce']);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SEGMENT = /^(?:[A-Za-z0-9._~-]{1,64}|:[a-z][A-Za-z0-9_]{0,31})$/;
const PERMISSION = /^[a-z][a-z0-9_-]{0,63}:[a-z][a-z0-9_-]{0,63}$/;
const PUBLIC_REASON = /^(?:setup|sign-in|health|webhook): .{8,200}$/;
export const isRoute = (value) => typeof value === 'object' && value !== null && value[ROUTE] === true;

function normalizePolicy(policy, id) {
  if (policy === undefined || policy === null) return null;
  const keys = typeof policy === 'object' && !Array.isArray(policy) ? Object.keys(policy) : [];
  if (keys.length === 1 && PERMISSION.test(policy.permission)) return Object.freeze({ permission: policy.permission });
  if (keys.length === 1 && policy.authenticated === true) return Object.freeze({ authenticated: true });
  if (keys.length === 2 && policy.public === true && PUBLIC_REASON.test(policy.reason)) {
    return Object.freeze({ public: true, reason: policy.reason });
  }
  throw new TypeError(
    `${id}: policy must be { permission }, { authenticated: true } or { public: true, reason: 'setup|sign-in|health|webhook: text' }`,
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
    authenticate,
    gateExempt,
    rateLimit,
  } = definition ?? {};
  const id = `${String(method)} ${String(path)}`;
  const bad = (why) => new TypeError(`${id}: ${why}`);
  if (gateExempt !== undefined && typeof gateExempt !== 'boolean') throw bad('gateExempt must be a boolean');
  let frozenRateLimit;
  if (rateLimit !== undefined) {
    if (
      rateLimit === null ||
      typeof rateLimit !== 'object' ||
      !Number.isInteger(rateLimit.capacity) ||
      rateLimit.capacity < 1 ||
      rateLimit.capacity > 10_000 ||
      !Number.isInteger(rateLimit.per_second) ||
      rateLimit.per_second < 1 ||
      rateLimit.per_second > 1000
    ) {
      throw bad('rateLimit must be { capacity: 1..10000, per_second: 1..1000 }');
    }
    frozenRateLimit = Object.freeze({ capacity: rateLimit.capacity, per_second: rateLimit.per_second });
  }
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
  const mode = idempotency ?? (method === 'GET' ? 'none' : 'optional');
  if (!['required', 'optional', 'none'].includes(mode) || (mode !== 'none' && method === 'GET')) {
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
  if (!['schema', 'json', 'raw'].includes(bodyMode)) throw bad('bodyMode must be schema, json or raw');
  if (bodyMode !== 'schema' && schema.body !== undefined)
    throw bad('a route with bodyMode json or raw cannot also declare a body schema');
  for (const n of names) if (!(n in (params.properties ?? {}))) throw bad(`the params schema does not describe :${n}`);
  return Object.freeze({
    [ROUTE]: true,
    id,
    method,
    path,
    stages: Object.freeze([...stages]),
    policy: normalizePolicy(policy, id),
    schema: Object.freeze({ params, query, body: schema.body }),
    handler,
    idempotency: mode,
    bodyMode,
    maxBodyBytes,
    coerceQuery: coerceQuery === true,
    scope,
    authenticate,
    gateExempt: gateExempt === true,
    rateLimit: frozenRateLimit,
  });
}
