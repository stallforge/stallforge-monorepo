---
title: The invite-only alpha
section: Start
order: 20
---

# The Invite-Only Alpha

The invite-only alpha is an early build that invited developers evaluate before public launch. It covers checkout, the required core plugins, and the plugin SDK, and the root alpha guide documents which features are not built yet so you can tell an intentional gap from a defect.

Two files at the repository root set the rules:

- `ALPHA.md` defines who can join, what works, what is not built, how to report a problem, and what the maintainer expects from alpha developers.
- `SECURITY.md` defines how to report a security issue privately and the expected response timeline.

The maintainer lists invited developers by GitHub handle in `ALPHA-DEVELOPERS.md` and runs `npm run alpha:check` before issuing invitations. That check fails unless `ALPHA-DEVELOPERS.md` lists 1 to 10 handles and the required alpha docs and GitHub issue forms exist. It is separate from `npm run ci:local`.

To try the platform locally, follow [Start Here](start-here.md). To inspect the automated verification suites and release rules, read [Testing and Verification](testing.md) and [Releasing Packages](releasing.md).
