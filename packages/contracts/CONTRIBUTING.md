# Contributing

## Branches

Two branches. `main` is protected and holds released code. It changes only through a pull request from `active-dev`, merged by the owner with a merge commit. `active-dev` is where all work and testing happen, in small signed commits. Nobody pushes to `main` or force-pushes.

## Commits

- Conventional Commits, for example `feat: add the manifest schema`. The summary is lowercase, has no trailing full stop and is at most 72 characters.
- Every commit carries a `Signed-off-by:` line (`git commit -s`). By signing off you confirm the Developer Certificate of Origin in the root `DCO` file.
- Every commit is SSH-signed.
- Git text never contains plan, phase, task, requirement or decision numbers. The planning documents live outside this repository. A commit-message hook and the `plan-ids:check` script enforce this.
- The product name appears in source code only in the brand module. Metadata files (package manifests, readme, changelog, rules text) may carry it. `brand:check` enforces both rules.

## Tests

Tests are written first and run against real dependencies. Every check fails before the change and passes after it. A test that cannot run (a missing tool or input) is skipped with a message that starts with "not run" and is never reported as passed. Test data is fake and recorded in the untracked file `.local/test-credentials.md`.

## RFC process

A change to the manifest schema, the SDK surface, a slot contract, the error codes, the event catalog, the money and tax rules, the idempotency protocol or the public API needs a request for comments (RFC).

1. Copy `rfc/0000-template.md` to `rfc/<next number>-<short-title>.md` and fill every heading.
2. Open a pull request into `active-dev`. The status line starts at `draft` and moves to `discussion`, then to `accepted`, `rejected` or `superseded`.
3. A breaking change to a stable entry needs at least 14 days of public discussion. That rule starts at the first public release. Before the first public release an RFC is a recorded decision with its rationale, accepted by the owner.
4. An accepted RFC is implemented in a separate pull request that links it. A breaking change also adds a migration note to `CHANGELOG.md`.
5. Deprecations are announced in the changelog before removal and last at least one major version once the SDK is at 1.0.

## Versions and releases

Plain semantic versioning on signed annotated tags. Before 1.0 a minor version may break an interface, and every break needs a migration note in the changelog. From 1.0 a breaking change needs a new major version. Entries in `public-surface.json` marked `experimental` may change in a minor version. The changelog is written from the conventional commits and the migration notes.
