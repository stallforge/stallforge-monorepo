import { createStorefrontClient } from '#storefront-client';
import { readEnv, type StoreEnv } from './env.ts';

// Server-only module. The server-only package is not on the allow-list, so this throws in the browser.
if (typeof window !== 'undefined') throw new Error('store.ts runs on the server only');

let cached: { env: StoreEnv; client: ReturnType<typeof createStorefrontClient> } | null = null;

export function store() {
  if (cached === null) {
    const env = readEnv(process.env);
    cached = {
      env,
      client: createStorefrontClient({
        baseUrl: env.apiUrl,
        publishableKey: env.publishableKey,
        origin: env.siteUrl,
      }),
    };
  }
  return cached;
}
