// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.

import type { ErrorEnvelope } from './types.js';

export type StorefrontSuccess<T> = { ok: true; status: number; body: T; headers: Headers };
export type StorefrontFailure = { ok: false; status: number; error: ErrorEnvelope['error']; headers: Headers };

export type ListProductsResult =
  | (StorefrontSuccess<ProductPage> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ListProductsInput = import('./types.js').ListProductsInput;

export declare const OPERATIONS: Readonly<Record<string, Readonly<{
  method: string;
  path: string;
  params: ReadonlyArray<{ in: string; name: string; required: boolean }>;
  body: boolean;
  security: ReadonlyArray<Record<string, readonly string[]>>;
  successStatuses: ReadonlyArray<number>;
}>>>;

export declare function createStorefrontClient(options: {
  baseUrl: string;
  publishableKey: string;
  origin?: string;
  fetch?: typeof fetch;
}): {
  listProducts: (input?: ListProductsInput, init?: { signal?: AbortSignal }) => Promise<ListProductsResult>;
};

export declare class StorefrontNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown });
}
export declare function readSessionToken(headers: Headers): string | null;

