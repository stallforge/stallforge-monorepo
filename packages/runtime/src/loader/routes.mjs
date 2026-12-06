// Manifest routes become routes of the route layer under /plugins/<name>/ with the declared policy. The handler is called
// by exported name; credentials never reach the plugin. Publishable routes are wrapped by the gate and the field filter.
import path from 'node:path';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { normalizeRouteAnswer } from '#sdk/host-contract';
import { HttpError } from '../http/errors.mjs';
import { filterResult, loadPublicFields } from '../http/public-fields.mjs';
import { FORBIDDEN_MESSAGE } from '../http/publishable.mjs';
import { defineRoute } from '../http/route.mjs';

const LISTED = new Set(errorCodes.codes.map((item) => item.code));
const WITHHELD = new Set(['authorization', 'cookie']);
const OPEN_QUERY = { type: 'object', additionalProperties: { type: 'string' }, properties: {} };

export const routeStagesFor = (manifest) =>
  manifest.type === 'database' ? ['setup', 'system', 'commerce'] : ['system', 'commerce'];

function toHttp(plugin, error) {
  const code = LISTED.has(error?.code) ? error.code : 'handler_failed';
  return new HttpError(code, `plugin ${plugin}: ${String(error?.message ?? 'the handler failed').slice(0, 300)}`, {
    details: error?.details ?? undefined,
  });
}

function policyOf(value) {
  if (value === 'publishable') return { publishable: true };
  return { permission: value };
}

function pluginHandler(manifest, route, call) {
  return async (ctx) => {
    const request = {
      method: ctx.method,
      path: route.path.replace(/:([A-Za-z0-9_]+)/g, (_, key) => encodeURIComponent(String(ctx.params[key] ?? ''))),
      params: { ...ctx.params },
      query: Object.fromEntries(
        Object.entries(ctx.query ?? {}).map(([key, value]) => [key, String(Array.isArray(value) ? value[0] : value)]),
      ),
      headers: Object.fromEntries(Object.entries(ctx.headers ?? {}).filter(([key]) => !WITHHELD.has(key))),
      body: ctx.body ?? null,
      ...(ctx.tenant !== undefined ? { tenant: ctx.tenant, store: ctx.store } : {}),
    };
    let answer;
    try {
      answer = await call(manifest.name, route.handler, request);
    } catch (error) {
      throw toHttp(manifest.name, error);
    }
    try {
      return normalizeRouteAnswer(answer);
    } catch {
      throw new HttpError(
        'handler_failed',
        `plugin ${manifest.name}: the handler ${route.handler} returned an invalid route answer`,
      );
    }
  };
}

function fieldFilter(route, pluginDir) {
  if (route.embed === true) return null;
  if (pluginDir === null || route.public_fields === undefined) return (value) => value;
  return loadPublicFields(path.join(pluginDir, route.public_fields));
}

/**
 * @param {object} manifest
 * @param {(plugin: string, handler: string, request: object) => Promise<unknown>} call
 * @param {string[]} [stages]
 * @param {{ gate?: { wrap: Function, preflight: Function } | null, pluginDir?: string | null, responseCache?: { wrap: Function } | null }} [options]
 */
export function buildRoutes(
  manifest,
  call,
  stages = routeStagesFor(manifest),
  { gate = null, pluginDir = null, responseCache = null } = {},
) {
  /** @type {ReturnType<typeof defineRoute>[]} */
  const out = [];
  /** @type {Map<string, { stages: string[], pairs: Array<{ method: string, routeKey: string }> }>} */
  const preflights = new Map();

  for (const route of manifest.routes ?? []) {
    const publishable = route.policy === 'publishable';
    const embed = publishable && route.embed === true;
    const routeKey = `${manifest.name}:${route.handler}`;
    const httpPath = `/plugins/${manifest.name}${route.path}`;
    let handler = pluginHandler(manifest, route, call);
    let publicFields;
    let prepare;

    if (publishable) {
      publicFields = fieldFilter(route, pluginDir);
      // Field filter and response cache sit inside the gate so tenant/store are known and the stored body is filtered.
      if (publicFields !== null) {
        const inner = handler;
        handler = async (ctx) => filterResult(await inner(ctx), publicFields);
      }
      if (responseCache !== null && route.cache !== undefined && embed !== true) {
        handler = responseCache.wrap(handler, {
          plugin: manifest.name,
          route: route.handler,
          path: httpPath,
          ttl_seconds: route.cache.ttl_seconds,
          invalidated_by: route.cache.invalidated_by,
        });
      }
      if (gate !== null && typeof gate.prepare === 'function') {
        prepare = (req) =>
          gate.prepare(req, {
            routeKey,
            embed,
            rateLimit: route.rate_limit,
            idempotency: route.idempotency,
          });
      } else if (gate !== null) {
        handler = gate.wrap(handler, {
          routeKey,
          embed,
          rateLimit: route.rate_limit,
          idempotency: route.idempotency,
        });
      } else {
        handler = async () => {
          throw new HttpError('forbidden', FORBIDDEN_MESSAGE);
        };
      }
    }

    out.push(
      defineRoute({
        method: route.method,
        path: httpPath,
        stages,
        policy: policyOf(route.policy),
        bodyMode: 'json',
        ...(!publishable ? { scoped: true } : {}),
        ...(prepare !== undefined ? { prepare } : {}),
        ...(route.idempotency !== undefined ? { idempotency: route.idempotency } : {}),
        ...(publishable && route.rate_limit !== undefined ? { rateLimit: route.rate_limit } : {}),
        ...(embed ? { embed: true } : {}),
        ...(publishable && !embed ? { publicFields } : {}),
        // Plugin handlers see every query string the caller sent; the closed default would refuse them all.
        schema: { query: OPEN_QUERY },
        handler,
      }),
    );

    if (!publishable || gate === null || embed) continue;

    let entry = preflights.get(httpPath);
    if (entry === undefined) {
      entry = { stages, pairs: [] };
      preflights.set(httpPath, entry);
    }
    entry.pairs.push({ method: route.method, routeKey });
  }

  for (const [httpPath, entry] of preflights) {
    out.push(
      defineRoute({
        method: 'OPTIONS',
        path: httpPath,
        stages: entry.stages,
        policy: { publishable: true },
        publicFields: (value) => value,
        idempotency: 'none',
        bodyMode: 'json',
        schema: { query: OPEN_QUERY },
        handler: async (ctx) => {
          // One OPTIONS per path: admit if any method's route key is allowed, and list only those methods.
          const allowedMethods = [];
          /** @type {{ status: number, headers: Record<string, string>, tenant: string, store: string } | null} */
          let admitted = null;
          for (const { method, routeKey } of entry.pairs) {
            try {
              const result = await gate.preflight({
                headers: ctx.headers,
                routeKey,
                allowMethods: [method],
              });
              admitted = result;
              if (!allowedMethods.includes(method)) allowedMethods.push(method);
            } catch (error) {
              if (!(error instanceof HttpError) || error.code !== 'forbidden') throw error;
            }
          }
          if (admitted === null) throw new HttpError('forbidden', FORBIDDEN_MESSAGE);
          return Object.freeze({
            status: 204,
            headers: Object.freeze({
              ...admitted.headers,
              'access-control-allow-methods': allowedMethods.join(', '),
            }),
            tenant: admitted.tenant,
            store: admitted.store,
          });
        },
      }),
    );
  }

  return out;
}
