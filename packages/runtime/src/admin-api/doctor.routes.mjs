// Admin health read model: the doctor checks over HTTP, cached briefly and one run at a time.
import { guarded } from '../http/admin-support.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { runDoctor } from '../ops/doctor.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const CACHE_MS = 10_000;

/** @type {WeakMap<object, { at: number, promise: Promise<any> | null, result: any }>} */
const cacheByServices = new WeakMap();

const GROUP_META = Object.freeze([
  { id: 'runtime', title_key: 'health.group.runtime' },
  { id: 'plugins', title_key: 'health.group.plugins' },
  { id: 'registry', title_key: 'health.group.registry' },
  { id: 'deployment', title_key: 'health.group.deployment' },
]);

const GROUP_OF = Object.freeze({
  node: 'runtime',
  config: 'runtime',
  store: 'runtime',
  migrations: 'runtime',
  'cookie-mode': 'runtime',
  clock: 'runtime',
  'data-dir': 'runtime',
  datadir: 'runtime',
  plugins: 'plugins',
  unreviewed: 'plugins',
  'unreviewed-plugins': 'plugins',
  registry_root_key: 'registry',
  key: 'deployment',
  'master-key': 'deployment',
  'database-tls': 'deployment',
  'database-postgres': 'deployment',
});

function normalizeStatus(status) {
  if (status === 'ok') return 'passed';
  if (status === 'warn') return 'warning';
  if (status === 'fail') return 'failed';
  if (status === 'skip') return 'not_checked';
  return 'not_checked';
}

function groupIdFor(checkId) {
  if (String(checkId).startsWith('deployment_')) return 'deployment';
  return GROUP_OF[checkId] ?? 'runtime';
}

export function shapeDoctorReport(report, { generatedAt, cached }) {
  const buckets = Object.fromEntries(GROUP_META.map((group) => [group.id, []]));
  for (const check of report.checks ?? []) {
    const group = groupIdFor(check.id);
    buckets[group].push({
      id: check.id,
      status: normalizeStatus(check.status),
      detail: check.message ?? check.detail ?? '',
    });
  }
  const groups = GROUP_META.map((group) => ({
    id: group.id,
    title_key: group.title_key,
    checks: buckets[group.id],
  }));
  const flat = groups.flatMap((group) => group.checks);
  return {
    generated_at: generatedAt,
    cached,
    node: report.node,
    disabled: report.disabled ?? [],
    groups,
    summary: {
      failed: flat.filter((item) => item.status === 'failed').length,
      warnings: flat.filter((item) => item.status === 'warning').length,
    },
  };
}

async function runSafeDoctor(services) {
  try {
    return await runDoctor({
      config: services.config,
      store: services.store,
      imageDir: services.imageDir ?? null,
      clock: {},
      env: process.env,
      deployment: { outboundProxy: services.outboundProxy ?? null },
    });
  } catch (error) {
    return {
      node: { runtime: 'node', version: process.version, supported: true },
      disabled: [],
      checks: [
        {
          id: 'doctor',
          status: 'fail',
          message: /** @type {{ message?: string }} */ (error)?.message ?? String(error),
        },
      ],
      exitCode: 1,
    };
  }
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/system/doctor',
      stages: afterSetup,
      policy: { permission: 'system:read' },
      idempotency: 'none',
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: {
            fresh: { type: 'string', maxLength: 8 },
          },
        },
      },
      handler: guarded(async (ctx) => {
        const services = get();
        const fresh = ctx.query.fresh === 'true' || ctx.query.fresh === '1';
        let entry = cacheByServices.get(services);
        if (!entry) {
          entry = { at: 0, promise: null, result: null };
          cacheByServices.set(services, entry);
        }
        const now = Date.now();
        const freshEnough = entry.result !== null && now - entry.at < CACHE_MS;
        if (!fresh && freshEnough && entry.promise === null) {
          return {
            body: shapeDoctorReport(entry.result, { generatedAt: new Date(entry.at).toISOString(), cached: true }),
          };
        }
        if (entry.promise) {
          const report = await entry.promise;
          const cached = !fresh && entry.result === report;
          return {
            body: shapeDoctorReport(report, {
              generatedAt: new Date(entry.at).toISOString(),
              cached: cached || (entry.result !== null && now - entry.at < CACHE_MS),
            }),
          };
        }
        const started = Date.now();
        entry.promise = runSafeDoctor(services).finally(() => {
          entry.promise = null;
        });
        const report = await entry.promise;
        entry.result = report;
        entry.at = started;
        return {
          body: shapeDoctorReport(report, {
            generatedAt: new Date(started).toISOString(),
            cached: false,
          }),
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin doctor routes are not bound to the kernel');
});
