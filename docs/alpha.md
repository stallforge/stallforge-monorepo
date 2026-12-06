---
title: The invite-only alpha
section: Start
order: 20
---

# The invite-only alpha

The alpha is an early build that a few invited developers try before the platform opens to the public. It covers the checkout, the core plugins and the plugin SDK. Features that are not built yet are listed in the alpha guide, so you can tell a gap from a bug.

Two files at the repository root carry the rules:

- `ALPHA.md` says who can join, what works, what is not built, how to report a problem and what the maintainer expects from alpha developers.
- `SECURITY.md` says how to report a vulnerability privately and how fast you get an answer.

The alpha developers are named in `ALPHA-DEVELOPERS.md`, by GitHub handle only. The maintainer runs `npm run alpha:check` before inviting anyone. It fails until the list holds 1 to 10 handles and the files above and the issue forms exist. It is not part of `npm run ci:local`.

To try the platform locally, start with [Start here](start-here.md). To find out how the checks around the alpha run, see [Testing and verification](testing.md).
