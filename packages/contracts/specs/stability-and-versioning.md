# Stability, versioning and deprecation (version 0.1.0, experimental)

## Versions

The SDK, the contracts and the other platform packages use plain semantic versioning. Before 1.0 they release in lockstep with one release command and share one version number. Independent versions start at SDK 1.0.

## The public surface

`public-surface.json` lists every entry a plugin or an operator may rely on:

- every SDK method (`sdk:data.get` and so on), the plugin module contract (`activate`, `dispose`, `handlers`, the context, the plain-data rules and the plain error shape), and every export of the SDK package;
- every contract file: the schemas, the slot registry, the error codes, the event catalog, the specifications, the golden vectors and the type declarations.

Each entry has a signature hash and a stability. A hash is the SHA-256 of the signature text (for an SDK symbol) or of the file bytes (for a contract file).

- `stable`: a change needs a version bump. After 1.0 a breaking change needs a new major version. Before 1.0 it needs a minor version bump and a migration note in the changelog.
- `experimental`: may change in a minor release without a migration note. Every slot is experimental until two implementations exist.

## The build check

`tools/surface-diff.mjs` compares the list with the one in the last release tag. It fails the build when a stable entry was removed, renamed, no longer stable, or has another hash, unless the version rule above holds. When no release exists yet it reports "not run". `tools/surface-files.mjs --check` fails when a contract file is missing from the list or its hash is out of date.

## The sdk range

A plugin declares the range of SDK versions it works with in the manifest field `sdk`: an exact version, `^`, `~` or `>=` with three numbers. The host checks it when the plugin loads and refuses an incompatible plugin with a clear message, before any plugin code is imported. A caret range on 0.x allows only patch changes (`^0.1.2` accepts 0.1.2 and later 0.1 patches, and `^0.0.3` accepts only 0.0.3).

## Deprecation

A deprecation is announced in the changelog under "Deprecated" with the version that deprecates it and the version that removes it, at least one release before removal. From 1.0 a deprecated stable entry stays for at least one major version. The current and the previous SDK major are supported side by side for a period after a new major ships.

## Changes

A change to a stable entry, to a slot contract, to the error codes or to the event catalog goes through the RFC process in `CONTRIBUTING.md`. A breaking change adds a migration note to the changelog. The error code list and the event catalog are stable closed lists: removing or changing an entry is breaking, and an addition changes the file hash, so it is recorded with a version bump as well.
