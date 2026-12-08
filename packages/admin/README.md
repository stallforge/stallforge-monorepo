# @stallforge/admin

Hashed static admin shell for Stallforge. The package builds ESM assets and a React vendor import map; the runtime serves them from `ADMIN_DIR` under a strict Content-Security-Policy. The shell talks only to public API routes through one API client and keeps the bearer token in `sessionStorage`.

## Build

```bash
npm run build -w @stallforge/admin
```

That runs the vendor build, the app build, rewrites asset names to hex hashes the runtime can mark immutable, then writes `dist/importmap.json`.

## Hosting modes

**Same origin (default).** Point the runtime `ADMIN_DIR` at `packages/admin/dist` (or the image copy of that folder). The runtime substitutes a per-response CSP nonce and inlines the import map into `index.html`.

**Static host.** Run `node tools/static-host.mjs` after a build. It writes `dist-static/index.html` with the import map inlined (nonce cleared), prints the import map sha256, and writes a sample `_headers` file whose Content-Security-Policy matches the runtime static CSP helper. Use this when the admin files are served from another origin than the API.

See the runtime hosting page for `ADMIN_DIR`, `ADMIN_SERVE`, and the admin static handler.

## About the name

Stallforge is a placeholder product name until the owner confirms the final brand.
