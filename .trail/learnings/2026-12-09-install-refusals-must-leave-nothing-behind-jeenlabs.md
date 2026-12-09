---
title: "Install refusals must leave nothing behind, but one check runs on the staged copy"
author: Jeenlabs
date: 2026-12-09
branch: active-dev
cost: { minutes: 10, tokens: 263104 }
id: l-db468106
scope: repo
status: active
src: agent
touches:
  - docs/registry.md
  - ".github/workflows/ci.yml"
  - ".changeset/runtime-payment-origins-shape.md"
  - packages/runtime/src/http/payment-origins.mjs
  - packages/runtime/test/http/payment-origins.test.mjs
  - packages/runtime/test/registry/payment-origins-flow.test.mjs
  - packages/runtime/test/registry/evidence-writer.test.mjs
  - packages/runtime/test/registry/install-flow.e2e.test.mjs
  - packages/runtime/test/registry/support/check-evidence.mjs
  - packages/runtime/test/registry/support/evidence-writer.mjs
---

## Decided
The install-flow test measures "nothing written before the hashes match" strictly for every refusal that fails at download. The one refusal found by comparing the index entry with the bundle manifest runs on the staged copy, so that case watches only the final plugin folder and plugin list, and a before/after tree diff proves nothing is left behind.

## Tried and ruled out
Counting every write under the plugins folder for all refusals: the entry-mismatch case writes into a private incoming folder and rolls it back, so the count was never zero. Moving that comparison ahead of staging would make the claim literal but changes install code, so it was left for the owner to decide.

## Watch out
Git hooks call biome and commitlint through npx without installing; when node_modules/.bin has no links the commit fails. Recreate the links locally, never skip the hooks.
In the code: packages/runtime/test/registry/install-flow.e2e.test.mjs (attempt, stagedCheck), packages/runtime/src/registry/install.mjs (stageFiles, compare after staging), .husky/pre-commit and commit-msg.
