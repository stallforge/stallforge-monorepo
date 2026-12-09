---
title: Admin CSP evidence producer writes spike-08 when EVIDENCE_DIR is set
author: Jeenlabs
date: 2026-12-09
branch: active-dev
id: l-e6e7a5d6
scope: repo
status: active
src: agent
touches:
  - packages/admin/test/csp-evidence.test.mjs
  - packages/admin/test/csp-evidence/break-report.mjs
  - packages/admin/test/csp-evidence/bundled-probe.mjs
  - packages/admin/test/csp-evidence/kit-probe.mjs
  - packages/admin/test/csp-evidence/react-copy.mjs
  - packages/admin/test/csp-evidence/tier3-probe.mjs
  - packages/admin/test/support/check-evidence.mjs
  - packages/admin/test/support/evidence-writer.mjs
  - packages/admin/tools/csp-evidence.mjs
---

## Decided
- The spike-08 producer is `packages/admin/tools/csp-evidence.mjs`. It serves the production admin dist under the production CSP (import-map hash), drives Chromium via Playwright, measures shell / kit / tier3 / deliberate-violation / bundled-React controls, and writes `$EVIDENCE_DIR/spike-08.json` only when that env is set.
- Probe pages load `theme-init` first so React's browser build finds `process.env.NODE_ENV`. The bundled-React control uses a distinct stand-in module URL, not a second copy of the vendor file (relative chunk imports break under `/probe/`).

## Tried and ruled out
- Reusing `tools/shared-react.mjs` as the evidence producer: it is a different smoke (PASS/FAIL labels) and does not emit the EVIDENCE.md shape.
- Copying the real `vendor/react.*.js` to `/probe/react-copy.js` for the bundled control: its relative chunk imports 404 under `/probe/`.

## In the code:
- `packages/admin/tools/csp-evidence.mjs`
- `packages/admin/test/support/evidence-writer.mjs`
- `packages/admin/test/csp-evidence/`
- Run: `EVIDENCE_DIR=<dir> node packages/admin/tools/csp-evidence.mjs`
