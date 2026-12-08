// The only module that touches the router. One pipeline per request: shutdown check, stage, version, body cap, JSON
import { SpanKind } from '@opentelemetry/api';
import { Hono } from 'hono';
import { negotiateVersion } from '#contracts/src/api/conventions.mjs';
import { uuidv7 } from '#contracts/src/ids.mjs';
import { isAllowedWhileLimited } from '../auth/limited.mjs';
import { silentLogger } from '../obs/log.mjs';
import { registerHttpMetrics } from '../obs/metrics.mjs';
import { finishSpan, withSpan } from '../obs/trace.mjs';
import { createValidator } from '../validate/validator.mjs';
import { canonicalBodyHash, parseJsonBody, readBody, streamBody } from './body.mjs';
import { HttpError, toHttpError } from './errors.mjs';
import { isRoute } from './route.mjs';
import { unionVary } from './vary.mjs';

const limitedDeniedOnce = new Set();
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;
const RESERVED = new Set([
  'content-length',
  'transfer-encoding',
  'api-version',
  'deprecation',
  'sunset',
  'x-request-id',
  'x-content-type-options',
  'referrer-policy',
  'idempotent-replayed',
]);
const isHealth = (route) => route.policy?.public === true && route.policy.reason.startsWith('health:');
const pickRequestId = (inbound) => (inbound !== null && REQUEST_ID.test(inbound) ? inbound : uuidv7());

function check(validate, value, where) {
  const outcome = validate(value);
  if (outcome.ok) return outcome.value;
  const { field, rule, message } = outcome.error;
  throw new HttpError('bad_input', `The ${where} is not valid: ${message}`, { details: { where, field, rule } });
}

function readQuery(rawUrl) {
  const grouped = new Map();
  for (const [key, value] of new URL(rawUrl).searchParams) {
    if (key === '__proto__') throw new HttpError('bad_input', 'The query contains a forbidden key.');
    grouped.set(key, grouped.has(key) ? [].concat(grouped.get(key), value) : value);
  }
  return Object.fromEntries(grouped);
}

function normalizeResult(result) {
  if (result === undefined || result === null) return { status: 204, headers: {} };
  const status = result.status ?? 200;
  if (
    typeof result !== 'object' ||
    [result.body, result.text, result.stream].filter((part) => part !== undefined).length > 1 ||
    !Number.isInteger(status) ||
    status < 200 ||
    status > 599
  ) {
    throw new TypeError(
      'a handler returns { status (200 to 599), headers, body }, { status, headers, text } or { status, headers, stream }',
    );
  }
  return { status, headers: result.headers ?? {}, body: result.body, text: result.text, stream: result.stream };
}

function errorResult(error, requestId) {
  const body = { error: { code: error.code, message: error.message.slice(0, 2000), request_id: requestId } };
  if (error.details) body.error.details = error.details;
  return { status: error.status, headers: error.headers, body };
}

function buildResponse(result, { requestId, versionHeaders, isPublic, replayed, warningList = [] }) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers ?? {})) {
    const lower = name.toLowerCase();
    if (
      (RESERVED.has(lower) && !(lower === 'content-length' && result.stream !== undefined)) ||
      (lower === 'cache-control' && !isPublic)
    ) {
      continue;
    }
    for (const item of [].concat(value)) headers.append(lower, String(item));
  }
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
  headers.set('x-request-id', requestId);
  for (const [name, value] of Object.entries(versionHeaders)) headers.set(name, value);
  if (replayed) headers.set('idempotent-replayed', 'true');
  if (Array.isArray(warningList) && warningList.length > 0) {
    headers.set('x-instance-warnings', warningList.join(','));
  }
  let payload = null;
  if (result.status !== 204 && result.status !== 304 && result.text !== undefined) {
    payload = result.text;
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain; charset=utf-8');
  } else if (result.status !== 204 && result.status !== 304 && result.stream !== undefined) {
    payload = result.stream;
  } else if (result.status !== 204 && result.status !== 304 && result.body !== undefined) {
    payload = JSON.stringify(result.body);
    headers.set('content-type', 'application/json; charset=utf-8');
  }
  return new Response(payload, { status: result.status, headers });
}

export function createRouteLayer(options = {}) {
  const {
    getStage,
    authorize,
    authenticate = async () => null,
    authenticateCustomer = null,
    versions = { supported: [0] },
    idempotency = null,
    logger = silentLogger,
    metrics = null,
    lifecycle = null,
    services = {},
    maxBodyBytes = 1_048_576,
    onDenied = null,
    gate = null,
    clientIp = (_request, env) => env?.incoming?.socket?.remoteAddress ?? null,
    publicLimit = null,
    requestScope = null,
    bindScope = null,
    resolveStoreScope = null,
    warnings = null,
  } = options;
  if (typeof getStage !== 'function') throw new TypeError('createRouteLayer needs getStage()');
  if (typeof authorize !== 'function')
    throw new TypeError('createRouteLayer needs authorize(): access control is required to start');
  negotiateVersion(undefined, versions);
  const newest = String(Math.max(...versions.supported));
  const validator = createValidator();
  const hooks = metrics === null ? null : registerHttpMetrics(metrics);
  const handlerServices = Object.freeze({ ...services, ...(metrics && { metrics }), ...(lifecycle && { lifecycle }) });
  const compiled = new Map();
  let app = null;

  function register(...routes) {
    if (app !== null) throw new Error('routes cannot be added after the first request');
    for (const route of routes) {
      if (!isRoute(route)) throw new TypeError('register() takes routes made by defineRoute from the route module');
      if (compiled.has(route.id)) throw new Error(`route registered twice: ${route.id}`);
      const { params, query, body } = route.schema;
      compiled.set(route.id, {
        route,
        params: validator.compile(params, { where: `${route.id} params` }),
        query: validator.compile(query, { coerce: route.coerceQuery, where: `${route.id} query` }),
        body: body === undefined ? null : validator.compile(body, { where: `${route.id} body` }),
      });
    }
  }

  const routes = () =>
    [...compiled.values()].map(({ route: r }) => ({
      id: r.id,
      method: r.method,
      path: r.path,
      stages: [...r.stages],
      policy: r.policy,
      ...(r.policy?.publishable === true ? { embed: r.embed === true } : {}),
    }));

  async function deny(route, actor, requestId, reason, code, message) {
    const record = { requestId, route: route.id, actorId: actor?.id ?? null, actorType: actor?.type ?? null, reason };
    logger.warn('access_denied', { request_id: requestId, route: route.id, actor_id: record.actorId, reason });
    try {
      await onDenied?.(record);
    } catch (error) {
      logger.error('denial_hook_failed', { error });
    }
    return new HttpError(code, message);
  }

  async function run(entry, c, requestId, state) {
    const { route } = entry;
    const request = c.req.raw;
    try {
      if (lifecycle?.isShuttingDown() && !isHealth(route)) {
        throw new HttpError('unavailable', 'The service is shutting down.', {
          headers: { 'retry-after': '5', connection: 'close' },
        });
      }
      const stage = getStage();
      if (!route.stages.includes(stage)) throw new HttpError('not_found', 'No such route.');
      state.release = gate?.admit(route) ?? null;
      const version = negotiateVersion(request.headers.get('api-version'), versions);
      if (!version.ok)
        throw new HttpError('bad_input', 'The Api-Version header is not a supported version.', {
          details: version.details,
        });
      state.versionHeaders = version.headers;

      const headers = Object.freeze(Object.fromEntries(request.headers));
      const ip = clientIp(request, c.env);
      const input = {
        requestId,
        method: route.method,
        route: route.path,
        headers,
        ip,
        services: handlerServices,
        fallback: async () => null,
      };
      let pending = null;
      const resolveActor = () =>
        (pending ??= Promise.resolve(
          route.authenticate
            ? route.authenticate({ ...input, fallback: () => authenticate(input) })
            : authenticate(input),
        ));
      const safeActor = async () => {
        try {
          return (await resolveActor()) ?? null;
        } catch (error) {
          if (route.policy?.public !== true) throw error;
          logger.warn('authentication_failed', { request_id: requestId, route: route.id, error });
          return null;
        }
      };

      let actor = null;
      if (route.policy === null) {
        // No declared policy: decide before reading anything, so the answer is 403 whatever the input is.
        actor = await resolveActor().catch(() => null);
        state.actorId = actor?.id ?? null;
        if (actor?.superuser !== true)
          throw await deny(route, actor, requestId, 'no_policy', 'forbidden', 'You may not do this.');
      }

      if (publicLimit && route.policy?.public === true && !isHealth(route)) {
        const verdict = publicLimit.check({
          route,
          ip,
          scope: typeof requestScope === 'function' ? requestScope({ route, headers }) : null,
        });
        if (!verdict.allowed) {
          throw new HttpError('rate_limited', 'Too many requests.', {
            headers: { 'retry-after': String(verdict.retryAfterSeconds) },
          });
        }
      }

      const streaming = route.bodyMode === 'stream';
      const bytes = streaming ? new Uint8Array(0) : await readBody(request, route.maxBodyBytes ?? maxBodyBytes);
      let body;
      if (route.bodyMode === 'raw' || streaming) {
        // raw keeps the bytes for ctx.rawBody; a stream is read by the handler through ctx.bodyStream
      } else if (bytes.byteLength > 0) {
        if (entry.body === null && route.bodyMode !== 'json')
          throw new HttpError('bad_input', 'This route does not take a body.');
        body = parseJsonBody(bytes, request.headers.get('content-type'));
      } else if (entry.body !== null) {
        throw new HttpError('bad_input', 'A JSON body is required.');
      }
      let rawParams;
      try {
        rawParams = { ...c.req.param() };
      } catch {
        throw new HttpError('bad_input', 'The path contains an invalid escape sequence.');
      }
      const params = check(entry.params, rawParams, 'path');
      const query = check(entry.query, readQuery(request.url), 'query');
      if (entry.body !== null) body = check(entry.body, body, 'body');

      // Customer and publishable routes are authorized by the storefront gate and customer cookie authenticator,
      // never by a staff session.
      let prepared = null;
      let resolvedStore = null;
      if (route.policy?.customer === true) {
        if (!route.prepare) {
          throw await deny(route, null, requestId, 'forbidden', 'forbidden', 'You may not do this.');
        }
        prepared = await route.prepare({
          method: route.method,
          headers,
          ip,
          host: headers.host ?? null,
        });
        actor =
          typeof authenticateCustomer === 'function'
            ? ((await authenticateCustomer({
                headers,
                tenant: prepared.tenant,
                store: prepared.store,
              }).catch(() => null)) ?? null)
            : null;
        state.actorId = actor?.id ?? null;
        if (actor === null || actor.type !== 'customer') {
          throw await deny(route, null, requestId, 'unauthenticated', 'unauthenticated', 'Sign in to use this route.');
        }
      } else if (route.prepare) {
        prepared = await route.prepare({
          method: route.method,
          headers,
          ip,
          host: headers.host ?? null,
        });
        if (route.credentials === true && typeof authenticateCustomer === 'function') {
          actor =
            (await authenticateCustomer({
              headers,
              tenant: prepared.tenant,
              store: prepared.store,
            }).catch(() => null)) ?? null;
          state.actorId = actor?.id ?? null;
        }
      } else if (route.policy !== null && route.policy.public !== true && route.policy.publishable !== true) {
        actor = (await resolveActor()) ?? null;
        state.actorId = actor?.id ?? null;
        if (actor === null)
          throw await deny(route, null, requestId, 'unauthenticated', 'unauthenticated', 'Sign in to use this route.');
        if (actor.limited === true && !isAllowedWhileLimited(route.method, route.path)) {
          const key = `${actor.sessionId ?? actor.id}:${route.method} ${route.path}`;
          if (!limitedDeniedOnce.has(key)) {
            limitedDeniedOnce.add(key);
            try {
              await handlerServices.audit?.recordNow?.({
                actor: { type: actor.type, id: actor.id },
                action: 'auth.limited_denied',
                target: `route:${route.id}`,
                outcome: 'denied',
                details: { path: route.path, method: route.method },
                requestId,
              });
            } catch (error) {
              logger.warn('limited_denial_audit_failed', { error });
            }
          }
          throw await deny(
            route,
            actor,
            requestId,
            'limited',
            'forbidden',
            'Two-step verification must be set up before using this route.',
          );
        }
        if (route.scoped === true && route.scope === undefined && typeof resolveStoreScope === 'function') {
          resolvedStore = await resolveStoreScope({ headers, actor });
        }
        if (route.policy.permission !== undefined) {
          const scope =
            route.scope !== undefined
              ? await route.scope({ params, query, body, headers, actor })
              : resolvedStore !== null
                ? {
                    ...(resolvedStore.tenantId ? { tenant_id: resolvedStore.tenantId } : {}),
                    ...(resolvedStore.storeId ? { store_id: resolvedStore.storeId } : {}),
                  }
                : {};
          if ((await authorize(actor, route.policy.permission, { route: route.id, scope, requestId })) !== true) {
            throw await deny(route, actor, requestId, 'forbidden', 'forbidden', 'You may not do this.');
          }
        }
        if (resolvedStore !== null && (resolvedStore.fromHeaders || actor.scope?.store_id !== undefined)) {
          await resolvedStore.verifyActive?.();
        }
      }

      const activeScope =
        prepared !== null && prepared !== undefined
          ? { tenant: prepared.tenant, store: prepared.store }
          : resolvedStore?.tenantId && resolvedStore?.storeId
            ? { tenant: resolvedStore.tenantId, store: resolvedStore.storeId }
            : null;
      const scopeRunner = prepared?.bindScope ?? bindScope;
      const extraHeaders = prepared?.headers ?? null;
      const extraCtx =
        prepared !== null && prepared !== undefined
          ? {
              tenant: prepared.tenant,
              store: prepared.store,
              ...(prepared.publishable !== undefined ? { publishable: prepared.publishable } : {}),
            }
          : activeScope !== null
            ? { tenant: activeScope.tenant, store: activeScope.store, scope: activeScope }
            : {};
      const runScopedWork =
        activeScope !== null && typeof scopeRunner === 'function' ? (fn) => scopeRunner(activeScope, fn) : (fn) => fn();
      // The gate's Vary is unioned with the handler's, so a handler that varies on another header keeps it.
      const mergeExtraHeaders = (res) => {
        if (extraHeaders === null) return res;
        const merged = { ...(res.headers ?? {}), ...extraHeaders };
        for (const name of Object.keys(merged)) if (name.toLowerCase() === 'vary') delete merged[name];
        const vary = unionVary(res.headers, extraHeaders);
        if (vary !== '') merged.vary = vary;
        return { ...res, headers: merged };
      };

      return await runScopedWork(async () => {
        let idempotencyKey = null;
        let held = null;
        if (route.idempotency !== 'none') {
          const key = request.headers.get('idempotency-key');
          if (key === null && route.idempotency === 'required')
            throw new HttpError('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
          if (key !== null) {
            if (!IDEMPOTENCY_KEY.test(key))
              throw new HttpError('bad_input', 'Idempotency-Key must be 1 to 255 visible ASCII characters.');
            idempotencyKey = key;
            held = await idempotency?.begin({
              key,
              method: route.method,
              route: route.path,
              routeId: route.id,
              actor,
              bodyHash: canonicalBodyHash(body),
              requestId,
            });
            if (held?.replay !== undefined) {
              state.replayed = true;
              return mergeExtraHeaders(held.replay);
            }
          }
        }

        const can = async (permission, scope = {}) => {
          const who = await safeActor();
          return who !== null && (await authorize(who, permission, { route: route.id, scope, requestId })) === true;
        };
        const ctx = Object.freeze({
          requestId,
          method: route.method,
          route: route.path,
          stage,
          params,
          query,
          body,
          rawBody: route.bodyMode === 'raw' ? Buffer.from(bytes) : null,
          bodyStream: streaming ? streamBody(request, { maxBytes: route.maxBodyBytes, signal: request.signal }) : null,
          headers,
          ip,
          actor,
          resolveActor: safeActor,
          can,
          idempotencyKey,
          services: handlerServices,
          logger: logger.child({ request_id: requestId }),
          ...extraCtx,
        });
        let result;
        try {
          result = normalizeResult(await route.handler(ctx));
        } catch (error) {
          await held?.release();
          throw error;
        }
        const finalResult = mergeExtraHeaders(result);
        if (held) await (finalResult.status >= 500 ? held.release() : held.complete(finalResult));
        return finalResult;
      });
    } catch (error) {
      const failure = toHttpError(error);
      if (failure.code === 'internal_error')
        logger.error('request_failed', { request_id: requestId, route: route.id, error });
      return errorResult(failure, requestId);
    }
  }

  function conclude(result, { request, requestId, route, state, startedAt }) {
    let warningList = [];
    try {
      const listed = typeof warnings === 'function' ? warnings() : [];
      warningList = Array.isArray(listed) ? listed.map(String) : [];
    } catch {
      warningList = [];
    }
    const response = buildResponse(result, {
      requestId,
      versionHeaders: state.versionHeaders,
      isPublic: route?.policy?.public === true || route?.policy?.publishable === true,
      replayed: state.replayed,
      warningList,
    });
    const seconds = (performance.now() - startedAt) / 1000;
    const templated = route?.path ?? 'unmatched';
    const quiet = route === null || (isHealth(route) && result.status < 400);
    logger[quiet ? 'debug' : 'info']('http_request', {
      request_id: requestId,
      method: request.method,
      route: templated,
      status: result.status,
      duration_ms: Math.round(seconds * 1000),
      actor_id: state.actorId,
    });
    hooks?.finished({ method: request.method, route: templated, status: result.status, seconds });
    return response;
  }

  const freshState = () => ({
    versionHeaders: { 'api-version': newest },
    actorId: null,
    replayed: false,
    release: null,
  });

  async function handle(entry, c) {
    const { route } = entry;
    const request = c.req.raw;
    const requestId = pickRequestId(request.headers.get('x-request-id'));
    const state = freshState();
    const startedAt = performance.now();
    const done = lifecycle === null ? () => {} : lifecycle.track();
    hooks?.started();
    try {
      const result = await withSpan(
        `${route.method} ${route.path}`,
        { 'http.request.method': route.method, 'http.route': route.path },
        async (span) => {
          const outcome = await run(entry, c, requestId, state);
          finishSpan(span, outcome.status);
          return outcome;
        },
        SpanKind.SERVER,
      );
      return conclude(result, { request, requestId, route, state, startedAt });
    } finally {
      state.release?.();
      done();
    }
  }

  function unmatched(c, error = null) {
    const request = c.req.raw;
    const requestId = pickRequestId(request.headers.get('x-request-id'));
    const failure = error === null ? new HttpError('not_found', 'No such route.') : toHttpError(error);
    if (error !== null && failure.code === 'internal_error')
      logger.error('request_failed', { request_id: requestId, route: 'unmatched', error });
    hooks?.started();
    return conclude(errorResult(failure, requestId), {
      request,
      requestId,
      route: null,
      state: freshState(),
      startedAt: performance.now(),
    });
  }

  function build() {
    if (app !== null) return app;
    const hono = new Hono();
    for (const entry of compiled.values()) hono.on(entry.route.method, entry.route.path, (c) => handle(entry, c));
    hono.notFound((c) => unmatched(c));
    hono.onError((error, c) => unmatched(c, error));
    app = hono;
    return app;
  }

  return { register, routes, build, fetch: (request, env) => build().fetch(request, env) };
}
