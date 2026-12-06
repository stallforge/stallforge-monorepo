# Docs

Product documentation lives here and builds with VitePress. Start at [index.md](index.md) for navigation across guides, built-in plugins, and extension slots.

## Commands

```bash
npm run docs:dev
npm run docs:check
npm run docs:build
```

`docs:check` verifies frontmatter, dead links, dead anchors, orphan pages, and forbidden identifier patterns across `docs/`.

## Packages

- `@stallforge/database-postgres` (private, under `plugins/database-postgres`), the official
  PostgreSQL provider for the `database` slot. Bundled in the runtime image and not published to npm.
  See that package's README for TLS modes, the bundle hash command, and how tests start PostgreSQL 18.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest, and documentation pages, may carry it.
