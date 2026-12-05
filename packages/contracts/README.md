# @stallforge/contracts

Schemas, specifications, golden vectors and shared tooling. Other packages depend on this one; this package depends on no other workspace package.

## Checks

From the monorepo root:

```bash
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm run brand:check
npm run plan-ids:check
npm test
```

TypeScript 7 type-checks the workspace. A TypeScript 6 copy lives in the root `tools/ts6` for tools that need the compiler API: run `npm run ts6:install` to install it.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source code only in `src/brand/index.mjs`. Metadata files may carry it.
