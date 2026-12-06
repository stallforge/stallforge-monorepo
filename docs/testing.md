---
title: Testing and verification
section: Guides
order: 60
---

# Testing and verification

The repository checks every contract, plugin boundary, route policy, and multi-tenant isolation rule automatically from the workspace root. See [Start here](start-here.md) for local installation and PostgreSQL bootstrap.

## Slot contract suites

Every slot shape in `packages/contracts/slot-shapes/*.json` generates a contract test suite in `packages/plugin-sdk/slot-suites/*.suite.mjs`. Any built-in or community plugin claiming a slot can run that slot's suite directly from `@stallforge/plugin-sdk/slot-suites`:

```ts
import { runSlotSuite } from '@stallforge/plugin-sdk/slot-suites';
import { createPlugin } from '../src/index.js';

runSlotSuite('payment', {
  createPlugin: () => createPlugin(/* test config or mock fetch */),
});
```

Regenerate or verify generated specs and slot suites after changing a slot shape:

```bash
npm run slot-shapes:check -w @stallforge/contracts
npm run surface:check -w @stallforge/contracts
npm run slot-suites:check -w @stallforge/plugin-sdk
```

Each alpha slot has a generated contract suite and documentation page:

- [Database slot](slots/database.md)
- [Payment slot](slots/payment.md)
- [Fulfillment slot](slots/fulfillment.md)
- [Tax slot](slots/tax.md)
- [Notification slot](slots/notification.md)
- [File storage slot](slots/file-storage.md)

## Slot coverage check

`npm run slot-coverage:check` verifies that every slot registered in `packages/contracts/slots.json` has a generated suite file and that each of the six alpha slots (`database`, `payment`, `fulfillment`, `tax`, `notification`, `file-storage`) is claimed by at least one required workspace plugin (or image-bundled `database` plugin) whose tests import and invoke `runSlotSuite('<slot>', ...)`. Other registry slots are reported for visibility. `npm run test:contract` runs the SDK contract tests alongside this coverage check.

## Two-tenant commerce run and leak detector

Data isolation is tested both at the data-API layer (`packages/runtime/test/tenancy/two-tenant.test.mjs`) and end to end across live HTTP routes on PostgreSQL 18 (`packages/runtime/test/e2e/two-tenant-commerce.e2e.test.mjs`):

```bash
export PG_TEST_URL='postgres://stallforge:stallforge_test@127.0.0.1:55432/stallforge'
export PG_PLUGIN_BUNDLE="$PWD/plugins/database-postgres/dist/database-postgres-0.1.0/index.mjs"

npm run test:two-tenant
```

`npm run test:two-tenant` runs both files serially (`--test-concurrency=1`). The commerce run provisions two independent tenants (each with its own store, `store_hosts` domain, `order` / `order_test` number series, `publishable_keys`, and store-scoped `secret` key), executes full storefront and admin flows in parallel and again sequentially with colliding handles, SKUs, `Idempotency-Key` values, and `inbound_events` ids, and asserts:

- Cross-tenant `GET` requests return `404` and cross-tenant secret-key headers return `403`.
- A publishable key on an unlisted origin is rejected (`403`).
- Every physical plugin table (`p_<plugin>__<table>`) and scoped core table (`files`, `number_series`, `number_issued`, `inbound_events`, `idempotency_keys`, `event_outbox`, `processed_events`, `publishable_keys`, `store_hosts`) inspected through PostgreSQL catalogs (`pg_tables`) and runtime row-level security contains zero `platform` rows, exact expected per-tenant counts, zero overlapping ids, and zero cross-tenant markers.

Run the PostgreSQL database bundle build (`cd plugins/database-postgres && npm run build`) first if `dist/` does not yet exist.

## Repository gates

Run one test process at a time when running PostgreSQL-backed suites:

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
npm run docs:build
```

For the full local CI sweep (`actionlint`, `zizmor`, Biome, `act`), run `npm run ci:local`. See [Releasing packages](releasing.md) for tarball checks, workflow linting, and the npm trusted publishing setup.
