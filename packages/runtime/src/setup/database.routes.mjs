// Database setup routes: test-connection, migrate (async) and status. Never echo connection text.

import { tlsFindings, validateConnectionInput } from '../database/tls-policy.mjs';
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute } from '../http/route.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const CONNECTION_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['owner_url', 'runtime_url'],
  properties: {
    owner_url: text(2048, 8),
    runtime_url: text(2048, 8),
    pooled: { type: 'boolean' },
    tls_mode: { type: 'string', enum: ['verify-full', 'verify-ca-pinned', 'encrypted-unverified', 'plain-local'] },
    ca_pem: text(65536, 0),
    acknowledge_unverified: { type: 'boolean' },
    acknowledgement: text(200, 0),
    local: { type: 'boolean' },
    dry_run: { type: 'boolean' },
  },
};

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (isListedCode(error?.code) && error.code !== 'internal_error') {
    return new HttpError(error.code, String(error.message).slice(0, 300), { details: error.details ?? undefined });
  }
  return error;
}

const actorOf = (ctx) => {
  const type = ctx.actor?.type === 'user' ? 'staff' : (ctx.actor?.type ?? 'system');
  return ctx.actor?.id ? { type, id: ctx.actor.id } : { type };
};

function databasePlugin(kernel) {
  const names =
    kernel.loader?.core
      ?.list?.()
      ?.filter(
        (plugin) =>
          plugin.state === 'active' &&
          (kernel.loader.core.manifestOf(plugin.name)?.slots ?? []).some((claim) => claim.slot === 'database'),
      )
      ?.map((plugin) => plugin.name) ?? [];
  if (names.length === 0)
    throw new HttpError('precondition_failed', 'no active database plugin', {
      details: { reason: 'no_database_plugin' },
    });
  return names[0];
}

function stripSecrets(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripSecrets);
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (/url|host|password|user|ca_pem|pem|connection/i.test(key)) continue;
    out[key] = stripSecrets(child);
  }
  return out;
}

export function createDatabaseRoutes(get) {
  const migrate = { permission: 'system:migrate' };
  const read = { permission: 'system:read' };
  return [
    defineRoute({
      method: 'POST',
      path: '/api/setup/database/test',
      stages: ['system'],
      policy: migrate,
      idempotency: 'none',
      maxBodyBytes: 65_536,
      schema: { body: CONNECTION_BODY },
      handler: async (ctx) => {
        try {
          const kernel = get();
          const { descriptor, warnings, summary } = validateConnectionInput(ctx.body);
          const plugin = databasePlugin(kernel);
          const result = await kernel.loader.core.callHandler(plugin, 'test_connection', { connection: descriptor });
          const facts = result?.facts ?? result ?? {};
          const findings = tlsFindings(facts);
          await kernel.audit.recordNow({
            actor: actorOf(ctx),
            action: 'database.test',
            target: 'database',
            outcome: 'success',
            details: { summary, warnings, findings: findings?.code ?? null },
            requestId: ctx.requestId,
          });
          if (warnings.includes('database-tls-unverified')) {
            await kernel.audit.recordNow({
              actor: actorOf(ctx),
              action: 'database.tls.unverified',
              target: 'database',
              outcome: 'success',
              details: { summary },
              requestId: ctx.requestId,
            });
          }
          return {
            body: stripSecrets({
              ...result,
              facts: stripSecrets(facts),
              findings,
              summary,
              warnings,
            }),
          };
        } catch (error) {
          throw toHttp(error);
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/api/setup/database/migrate',
      stages: ['system'],
      policy: migrate,
      idempotency: 'none',
      maxBodyBytes: 65_536,
      schema: { body: CONNECTION_BODY },
      handler: async (ctx) => {
        try {
          const kernel = get();
          if (kernel.stage.current() === 'commerce')
            throw new HttpError('conflict', 'the instance already uses PostgreSQL', {
              details: { reason: 'already_migrated' },
            });
          if (kernel.cutover.busy()) throw new HttpError('conflict', 'a migration is already running');
          const { descriptor, warnings, summary } = validateConnectionInput(ctx.body);
          const plugin = databasePlugin(kernel);
          const result = await kernel.loader.core.callHandler(plugin, 'test_connection', { connection: descriptor });
          if (result?.ready_for_migration !== true) {
            const failed = (result?.checks ?? []).filter((check) => check.ok === false).map((check) => check.id);
            throw new HttpError('precondition_failed', 'the target is not ready for migration', {
              details: { reason: 'not_ready', failed },
            });
          }
          await kernel.audit.recordNow({
            actor: actorOf(ctx),
            action: 'database.migrate.requested',
            target: 'database',
            outcome: 'success',
            details: { summary, warnings, dry_run: ctx.body.dry_run === true },
            requestId: ctx.requestId,
          });
          if (warnings.includes('database-tls-unverified')) {
            await kernel.audit.recordNow({
              actor: actorOf(ctx),
              action: 'database.tls.unverified',
              target: 'database',
              outcome: 'success',
              details: { summary },
              requestId: ctx.requestId,
            });
          }
          const run = kernel.cutover.run({
            connection: descriptor,
            plugin,
            dryRun: ctx.body.dry_run === true,
          });
          // Fire and forget; status() holds progress and errors.
          Promise.resolve(run).catch(() => undefined);
          const status = kernel.cutover.status();
          return { status: 202, body: { migration_id: status.migration_id } };
        } catch (error) {
          throw toHttp(error);
        }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/api/setup/database/status',
      stages: ['system', 'commerce'],
      policy: read,
      handler: async () => {
        const kernel = get();
        const status = kernel.cutover.status();
        return {
          body: {
            state: status.state,
            step: status.step,
            migration_id: status.migration_id,
            tables: (status.tables ?? []).map(({ name, rows, copied }) => ({ name, rows, copied })),
            error: status.error ? { code: status.error.code, message: status.error.message } : null,
          },
        };
      },
    }),
  ];
}

export const routes = createDatabaseRoutes(() => {
  throw new Error('the database routes are not bound to the kernel');
});
