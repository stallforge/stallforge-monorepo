# Changelog

## Unreleased

Nothing yet.

## 0.2.0

The first monorepo version of the command line tool.

### Added

- Create, dev, test, validate, publish and doctor commands.
- Rolldown-backed bundle build with pin check, two-folder rebuild compare, and registry entry hashes.
- The plugin templates ship inside the package (`template/`), kept equal to their source by `templates:check` and `templates:write`; the package no longer depends on a separate template package.

### Migration notes

- None.

### Deprecated

- Nothing.
