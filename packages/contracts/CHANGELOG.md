# Changelog

Versions follow semantic versioning. Before 1.0 a minor version may break an interface and always carries a migration note. Deprecations are announced here before removal.

## Unreleased

### Added

- Event catalog entries `privacy.erasure_requested`, `privacy.erasure_completed`, `customer.deletion_requested` and `order.shipped` with strict payload schemas.
- Event catalog entries `cache.purge_requested` (route tags and the source event, for CDN plugins) and `housekeeping.run` (the host interval elapsed, for plugins that prune their own tables).
- Event catalog entries `invoice.issued`, `invoice.voided`, `credit_note.issued` and `credit_note.voided` (RFC 0022) with identifier-only payloads for the optional invoicing plugin.
- Tax slot contract version 0.4.0: optional `customer` (`customer_id`, `group_ids`) on `calculate` input (RFC 0021).
- Event catalog entries `cart.updated` and `stock.low` (RFC 0020) with strict payload schemas.

### Migration notes

Existing plugins need no change. Plugins that participate in erasure declare `privacy.erasure_requested` under `events.subscribes` and `privacy.erasure_completed` under `events.emits`. A CDN plugin lists `cache.purge_requested`, and a plugin with its own operational tables lists `housekeeping.run`, under `events.subscribes`. Plugins that react to invoicing list the four invoice and credit-note events under `events.subscribes`. Existing tax providers need no change for the optional `customer` key on `calculate`. Plugins that emit or subscribe to `cart.updated` or `stock.low` list those names under `events.emits` or `events.subscribes`.

## 0.4.0

Guarded atomic adjust, the database slot shape 0.3.0, number series and shared data conformance cases.

### Added

- Data API operation `adjust` (also a `batch` operation): a guarded atomic change of one row with up to 5 guards (`require`), a numeric `add` on `integer`, `bigint_string` and `money` columns (up to 10), and an optional `set`. The reference store, the schema, `types/data-api.d.ts` and `specs/data-api.md` carry it.
- `src/data-api/conformance-cases.mjs` (`TABLES`, `dataBackendCases`): the cases every data backend runs, with the adjust cases.
- `src/data-api/physical-name.mjs` (`physicalTableName`): the table name rule, cut with a hash to 63 characters.
- Number series: `specs/numbers.md`, `types/numbers.d.ts`, `src/numbers/reference-series.mjs` and the manifest capability `numbers:use`.
- Optional manifest fields `lock_timeout_ms` (100 to 30000, default 5000) and `statement_timeout_ms` (1000 to 120000, default 30000), the export `MIGRATION_TIMEOUTS`, and both fields filled by `normalizeManifest`.
- `slot-shapes/<slot>.json` for all 20 slots (handler names, plain-data schemas, error codes, examples, rules and plugin cases as data), `schemas/slot-shape.schema.json`, the helpers in `src/slot-shapes/`, and `tools/slot-shapes-sync.mjs`, which writes handler names into `slots.json` and a spec per slot and checks both.
- Optional manifest field `required` (boolean, default false) for core plugins that cannot be disabled or removed.

### Changed

- The `database` slot shape is at contract version 0.3.0 with ten handlers: `ping`, `test_connection`, `query`, `begin`, `tx_query`, `commit`, `rollback`, `execute`, `migrate` and `close`. `execute` carries eight operations including `adjust`. A transaction is an id, every call may carry a connection descriptor, and values are plain data.
- `OPERATIONS` of the reference store has eight members and ends with `adjust`.
- `slots.json` lists the handlers of every slot; payment stays at 0.1.0, database at 0.3.0, and the other slots at 0.2.0.
- `specs/slot-payment.md` is generated from the payment shape and keeps the same facts.

### Deprecated

Name what is deprecated, the version that deprecates it, and the version that removes it.

### Removed

### Fixed

### Security

### Migration notes

The manifest schema gained the optional field `required` and optional migration timeouts; existing manifests stay valid and receive the timeout defaults on normalize. Slot suites no longer report shape pending: a plugin for one of the 19 slots must export the handlers listed in `slots.json` and pass the cases of its shape file. A database provider must export the ten handlers of the 0.3.0 database shape. Manifests written for an older sdk range must raise their sdk range to match the current SDK.
