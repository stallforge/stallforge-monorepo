---
title: Hosting the Admin
section: Guides
order: 40
---

# Hosting the Admin

The admin UI is a static build. You can serve it from the runtime on the same origin, or host the files anywhere else and point them at the public API.

The signed-in shell is a full-height chrome frame: top bar (store name, command palette, connection chip, help, identity), hybrid sidebar (icon plus label from each nav entry’s `icon` slug), and a main region every registered page inherits. Home adds a status-pill row (health, setup progress, catalog) and shortcuts before the widget grid. Light and dark both use `@stallforge/design-tokens`; floating detail cards use the kit’s `DetailCard` (tray shadow) when a page needs to inspect one entity over a workspace.

## Same Origin (Default)

With `ADMIN_SERVE` left on (the default), the runtime serves the built files under `/admin`. Those static routes stay registered through the commerce stage so the shell remains reachable after database cutover. The admin directory defaults to the image admin folder (`ADMIN_DIR` unset). Operators keep one origin for API and UI, which matches the strict content security policy the runtime attaches to the shell.

First-run setup still works when serving is turned off: setup routes are separate from the static admin shell.

## Hosted Elsewhere

Set `ADMIN_SERVE=false` and deploy the build as ordinary static files. The build's `config.json` (or the runtime's generated `/admin/config.json` when it serves) names the API:

- `api_base`: empty string when the API shares the page origin; otherwise an absolute `https://` API origin
- `same_origin`: `true` only when `api_base` is empty

The admin only ever calls the public HTTP API. It does not open the database or load plugins itself.

## Content Security Policy

When the runtime serves the shell it sends a per-response content security policy:

- `default-src 'none'` and `frame-ancestors 'none'` so the page cannot be framed and nothing loads by default
- `script-src 'self'` plus a per-response nonce for the import map and module entry (no `unsafe-inline`, no `unsafe-eval`)
- `style-src 'self'`, `img-src 'self'`, `connect-src 'self'` for same-origin assets and API calls
- `base-uri 'none'` and `form-action 'self'`

The nonce is generated for each HTML response and must match the nonce attribute on the import map and module script tags. Hashed long-cache assets under `/admin/assets/` do not need the nonce.

A later admin integration guide will cover mounting the same build against a remote API origin and the matching CSP variant that allows that origin on `script-src`, `img-src`, and `connect-src`.

## Settings

| Setting | Role |
|---|---|
| `ADMIN_SERVE` | When false, every `/admin` static path answers not found; setup and API routes keep working |
| `ADMIN_DIR` | Folder with `index.html`, `importmap.json`, and assets; missing folder means not found, not a boot failure |
