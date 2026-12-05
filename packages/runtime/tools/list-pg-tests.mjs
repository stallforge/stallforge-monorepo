#!/usr/bin/env node
/**
 * Lists test files for `npm run test:pg`.
 *
 * Parallel files share one Node process; serial files run after, concurrency 1.
 * Conformance groups each run in their own process on a slot database, then the
 * merge file runs last in serial.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFORMANCE_GROUPS } from '#sdk/conformance';

const PARALLEL = [
  'test/data/pg-backend.test.mjs',
  'test/data/pg-tracer.test.mjs',
  'test/database/active.test.mjs',
  'test/database/contract.test.mjs',
  'test/database/migrate-pg.test.mjs',
  'test/database/tracer.test.mjs',
  'test/tenancy/attacks.test.mjs',
  'test/tenancy/default-scope.test.mjs',
  'test/tenancy/rls.test.mjs',
  'test/tenancy/scoped-tx.test.mjs',
  'test/gate/gated-store.test.mjs',
  'test/idempotency/concurrency.test.mjs',
  'test/idempotency/inbound.test.mjs',
  'test/idempotency/reference-compare.test.mjs',
  'test/idempotency/semantics.test.mjs',
  'test/idempotency/tracer.test.mjs',
  'test/numbers/concurrency.test.mjs',
  'test/outbox/concurrency.test.mjs',
  'test/outbox/tracer.test.mjs',
  'test/providers/cache-shared.test.mjs',
  'test/providers/job-ticks.test.mjs',
  'test/providers/lock.test.mjs',
  'test/providers/queue.test.mjs',
  'test/setup/database-routes.test.mjs',
  'test/setup/database-tracer.test.mjs',
  'test/setup/stage-commerce.test.mjs',
  'test/loader/tables-postgres.test.mjs',
  'test/ops/doctor-postgres.test.mjs',
  'test/cutover/dry-run.test.mjs',
  'test/cutover/failures.test.mjs',
  'test/cutover/lag.test.mjs',
  'test/cutover/recovery.test.mjs',
  'test/cutover/refusals.test.mjs',
  'test/cutover/scoped.test.mjs',
  'test/cutover/tracer.test.mjs',
  'test/kernel/boot-postgres.test.mjs',
  'test/kernel/cutover-kernel.test.mjs',
];

const SERIAL = [
  'test/database/provider-contract.test.mjs',
  'test/conformance-pg.test.mjs',
  'test/conformance-pg-merge.test.mjs',
];

/** One entry per host-conformance group; the runner spawns each with CONFORMANCE_GROUP set. */
export const CONFORMANCE = CONFORMANCE_GROUPS.map((group) => ({
  group,
  file: 'test/conformance-pg-group.test.mjs',
}));

const WORKER_FILES = [
  'test/ops/healthcheck-worker.test.mjs',
  'test/worker/consumers.test.mjs',
  'test/worker/follow.test.mjs',
  'test/worker/health.test.mjs',
  'test/worker/housekeeping.test.mjs',
  'test/worker/jobs.test.mjs',
  'test/worker/refusals.test.mjs',
  'test/worker/shutdown.test.mjs',
  'test/worker/tracer.test.mjs',
];

/** Main list length (parallel + serial); grouping test locks this. */
export const MAIN_FILE_COUNT = 40;

export const LISTS = {
  parallel: PARALLEL,
  serial: SERIAL,
  worker: WORKER_FILES,
  conformance: CONFORMANCE,
};

function assertPresent(list, label) {
  const missing = list.filter((file) => !existsSync(join(process.cwd(), file)));
  if (missing.length > 0) {
    console.error(`list-pg-tests (${label}): missing ${missing.join(', ')}`);
    process.exit(1);
  }
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const worker = args.includes('--worker');
  const groupAt = args.indexOf('--group');
  const group = groupAt >= 0 ? args[groupAt + 1] : null;
  const lists = LISTS;
  const allMain = [...PARALLEL, ...SERIAL];
  if (asJson) {
    assertPresent(PARALLEL, 'parallel');
    assertPresent(SERIAL, 'serial');
    assertPresent(WORKER_FILES, 'worker');
    assertPresent(
      CONFORMANCE.map((entry) => entry.file),
      'conformance',
    );
    process.stdout.write(`${JSON.stringify(lists)}\n`);
    return;
  }
  if (worker) {
    assertPresent(WORKER_FILES, 'worker');
    process.stdout.write(WORKER_FILES.join(' '));
    return;
  }
  if (group === 'parallel' || group === 'serial') {
    assertPresent(lists[group], group);
    process.stdout.write(lists[group].join(' '));
    return;
  }
  if (group === 'conformance') {
    assertPresent(
      CONFORMANCE.map((entry) => entry.file),
      'conformance',
    );
    process.stdout.write(JSON.stringify(CONFORMANCE));
    return;
  }
  assertPresent(allMain, 'main');
  process.stdout.write(allMain.join(' '));
}

const runningAsCli = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (runningAsCli) main();
