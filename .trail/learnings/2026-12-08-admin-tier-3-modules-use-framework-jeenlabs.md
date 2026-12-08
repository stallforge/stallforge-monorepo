---
title: Admin tier 3 modules use framework-neutral mount with a frozen host
author: Jeenlabs
date: 2026-12-08
branch: active-dev
id: l-ac602fff
scope: repo
status: active
src: agent
touches:
  - packages/contracts/src/admin/module-contract.mjs
  - packages/runtime/src/admin-api/static-modules.routes.mjs
  - packages/admin/src/modules/host.ts
  - packages/admin/tools/shared-react.mjs
---

## Decided
- Plugin admin modules export `default { mount(container, host) }` (option 1), not a shared-React component and not a frame bridge in this release.
- Modules are served only for official or reviewed plugins (or unreviewed while the instance setting is on); size cap is 256 KiB (`MODULE_BYTES`).
- A bad module is logged and left out of the index; it does not refuse the whole plugin.
- Host `t` stays synchronous for this contract; a later frame runner remains a compatible direction, not a promise.

## Tried and ruled out
- Option 2 (shared React component): the shared-library spike proved the import-map mechanism with a stand-in library, not a real React hook tree under the vendor bundle, so tying the published contract to React was not justified.
- Option 3 (frame-isolated): strongest isolation but needs a bridge and kit-in-a-frame story this release does not have.

## In the code:
- `packages/contracts/src/admin/module-contract.mjs`
- `packages/runtime/src/admin-api/static-modules.routes.mjs`
- `packages/admin/src/modules/host.ts`
- `packages/admin/tools/shared-react.mjs`
