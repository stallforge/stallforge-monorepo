---
title: Testing and verification
section: Guides
order: 60
---

# Testing and Verification

You run contract suites, plugin boundary checks, route policy checks, and multi-tenant isolation tests from the monorepo root. See [Start Here](start-here.md) for installation and PostgreSQL 18 bootstrap.

## Run Slot Contract Suites

Every slot shape in `packages/contracts/slot-shapes/*.json` generates a contract suite in `packages/plugin-sdk/slot-suites/*.suite.mjs`. Any built-in or community plugin claiming a slot runs that suite with `runSlotSuite` from `@stallforge/plugin-sdk/slot-suites`:

```ts
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSlotSuite } from '@stallforge/plugin-sdk/slot-suites';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = await runSlotSuite('payment', dir, {
  allowRelative: true,
});
assert.equal(report.ok, true);
```

Verify generated specs and slot suites after editing any slot shape:

```bash
npm run slot-shapes:check -w @stallforge/contracts
npm run surface:check -w @stallforge/contracts
npm run slot-suites:check -w @stallforge/plugin-sdk
```

Each alpha slot has a generated contract suite and guide:

- [Database Slot](slots/database.md)
- [Payment Slot](slots/payment.md)
- [Fulfillment Slot](slots/fulfillment.md)
- [Tax Slot](slots/tax.md)
- [Notification Slot](slots/notification.md)
- [File Storage Slot](slots/file-storage.md)

## Verify Slot Coverage

`npm run slot-coverage:check` confirms that every slot in `packages/contracts/slots.json` has a generated suite file and that each of the six alpha slots (`database`, `payment`, `fulfillment`, `tax`, `notification`, `file-storage`) is claimed by at least one required workspace plugin (or image-bundled `database` plugin) whose tests invoke `runSlotSuite('<slot>', ...)`. `npm run test:contract` runs the contract tests together with this coverage check.

## Run the Two-Tenant Commerce Verification

Data isolation is tested at the data-API layer (`packages/runtime/test/tenancy/two-tenant.test.mjs`) and end to end on PostgreSQL 18 (`packages/runtime/test/e2e/two-tenant-commerce.e2e.test.mjs`):

```bash
export PG_TEST_URL='postgres://stallforge:stallforge_test@127.0.0.1:55432/stallforge'
export PG_PLUGIN_BUNDLE="$PWD/plugins/database-postgres/dist/database-postgres-0.1.0/index.mjs"

npm run test:two-tenant
```

`npm run test:two-tenant` runs both files serially (`--test-concurrency=1`). The commerce suite creates two independent tenants (each with its own store, `store_hosts` domain, `order` and `order_test` number series, `publishable_keys`, and store-scoped secret key), runs full storefront and admin flows in parallel and sequentially with colliding handles, SKUs, `Idempotency-Key` values, and `inbound_events` ids, and asserts:

- Cross-tenant `GET` requests return `404` and cross-tenant secret keys return `403`.
- Publishable keys reject unlisted `Origin` headers with `403`.
- Every physical plugin table (`p_<plugin>__<table>`) and scoped core table (`files`, `number_series`, `number_issued`, `inbound_events`, `idempotency_keys`, `event_outbox`, `processed_events`, `publishable_keys`, `store_hosts`) inspected via `pg_tables` and row-level security contains zero `platform` rows, exact per-tenant counts, zero overlapping ids, and zero cross-tenant markers.

Build the PostgreSQL database plugin bundle (`npm run build -w @stallforge/database-postgres`) first if `plugins/database-postgres/dist/` does not yet exist.

## Run Repository Gates

Run one PostgreSQL test process at a time:

```bash
npm run lint
npm run typecheck
npm test
npm run test:contract
npm run test:route-policy
npm run test:import-boundary
npm run test:two-tenant
npm run test:e2e
npm run test:conformance-pg
npm run brand:check
npm run plan-ids:check
npm run docs:check
npm run docs:build
```

Run `npm run ci:local` for the full local CI sweep (`actionlint`, `zizmor`, Biome, `act`). See [Releasing Packages](releasing.md) for tarball checks, workflow linting, and npm trusted publishing.
