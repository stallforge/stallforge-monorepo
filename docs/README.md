# Docs

Product documentation lives here.

## Concepts

- [How plugins work together](./concepts.md): slot calls, declared services, table isolation and money helpers.

## Slots

- [Payment](./slots/payment.md): sessions, authorize, capture, void and refund.
- [File storage](./slots/file-storage.md): whole-file and streaming upload and read.
- [Tax](./slots/tax.md): line tax, jurisdiction and rounding.

## Packages

- `@stallforge/database-postgres` (private, under `plugins/database-postgres`): the official
  PostgreSQL provider for the `database` slot. Bundled in the runtime image; not published to npm.
  See that package's README for TLS modes, the bundle hash command and how tests start PostgreSQL 18.
