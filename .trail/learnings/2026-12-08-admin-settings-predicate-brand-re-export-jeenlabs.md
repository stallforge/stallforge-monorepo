---
title: admin settings predicate brand re-export
author: Jeenlabs
date: 2026-12-08
branch: active-dev
cost: { minutes: 25, tokens: 90000 }
id: l-1ecc5ecb
scope: repo
status: active
src: agent
touches:
  - packages/admin/src/brand/predicate.ts
  - packages/admin/src/forms/visibility.ts
  - packages/admin/test/i18n-pseudo.test.ts
---

Admin source outside packages/admin/src/brand/ cannot contain the package-scope literal. Import evaluatePredicate and predicate vectors only through src/brand/predicate.ts; keep typecheck shims on tsconfig paths for the contracts .mjs subpaths. Dynamic labelKey strings must stay concatenation or check-i18n treats the template as a missing English key. i18n-pseudo must load every locales/copy-map/*.json file once settings.json exists.
