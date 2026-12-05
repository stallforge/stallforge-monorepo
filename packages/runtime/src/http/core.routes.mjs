// Liveness, readiness and metrics. Handlers read services from ctx.services, so importing this module starts nothing.
import { defineRoute, STAGES } from './route.mjs';

// A scraper may present a bearer token that matches the token file; anything else falls back to the normal sign-in.
async function metricsAuthenticate(input) {
  const match = /^Bearer (\S{1,512})$/.exec(input.headers.authorization ?? '');
  if (match !== null && input.services.metricsToken?.matches(match[1]) === true) {
    return { id: 'metrics-scraper', type: 'service', grants: ['metrics:read'] };
  }
  return input.fallback();
}

export const routes = [
  defineRoute({
    method: 'GET',
    path: '/health/live',
    stages: STAGES,
    policy: { public: true, reason: 'health: liveness probe for the container runtime' },
    handler: async () => ({ body: { status: 'ok' } }),
  }),
  defineRoute({
    method: 'GET',
    path: '/health/ready',
    stages: STAGES,
    policy: { public: true, reason: 'health: readiness probe for the container runtime' },
    handler: async (ctx) => {
      const { lifecycle, readiness } = ctx.services;
      const report = readiness === undefined ? { ok: true, checks: [] } : await readiness.run();
      const ready = lifecycle.isReady() && report.ok;
      const body = { status: ready ? 'ready' : 'not_ready' };
      if (await ctx.can('system:read')) body.checks = report.checks;
      return { status: ready ? 200 : 503, body };
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/metrics',
    stages: STAGES,
    policy: { permission: 'metrics:read' },
    authenticate: metricsAuthenticate,
    handler: async (ctx) => ({
      headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' },
      text: ctx.services.metrics.render(),
    }),
  }),
];
