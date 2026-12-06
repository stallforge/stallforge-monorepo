# Runtime

The kernel and the container image. Not published to npm.

## Checks

Run the shared checks at the repository root:

- `npm test`
- `npm run lint`
- `npm run typecheck`
- `npm run brand:check`
- `npm run plan-ids:check`

Run runtime-specific checks inside `packages/runtime` (or with `-w @stallforge/runtime`):

- `npm run check:deps`
- `npm run check:routes`
- `npm run check:boundaries`
- `npm run check:sqlite-api`
- `npm run check:scope`
- `npm run check:writers`
- `npm run check:n1`

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
