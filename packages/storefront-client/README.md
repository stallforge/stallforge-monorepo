# `@stallforge/storefront-client`

Private workspace package. Typed HTTP client for the storefront API subset, generated from the OpenAPI document in `@stallforge/contracts`.

## Install

Workspace-only for now. From the monorepo root the package is linked automatically after `npm ci --ignore-scripts`.

## Usage

```js
import { createStorefrontClient } from '@stallforge/storefront-client';

const client = createStorefrontClient({
  baseUrl: 'https://shop-api.example.test',
  publishableKey: 'pk_example_test_key',
  // Server-side callers set Origin; browsers send their own and should omit this.
  origin: 'https://shop.example.test',
});

const result = await client.listProducts({ limit: 20 });
if (result.ok) {
  console.log(result.status, result.body.items.length);
} else {
  console.error(result.status, result.error.code, result.error.message);
}
```

Each method resolves to `{ ok: true, status, body, headers }` or `{ ok: false, status, error, headers }`. Transport failures reject with `StorefrontNetworkError`. Documented 4xx and 5xx answers never throw.

## Generated files

Files under `src/generated/` and `docs/api-reference.md` are produced by the in-repo generator. Do not edit them by hand.

```bash
npm run generate -w @stallforge/storefront-client
npm run generate:check -w @stallforge/storefront-client
```

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source code only through the contracts brand module. Metadata files may carry it.
