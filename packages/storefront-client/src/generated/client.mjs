// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.

import { createCaller, StorefrontNetworkError, readSessionToken } from '../runtime.mjs';

export const OPERATIONS = Object.freeze({
  listProducts: Object.freeze({
    method: "GET",
    path: "/plugins/catalog/store/products",
    params: Object.freeze([{"in":"query","name":"category","required":false},{"in":"query","name":"collection","required":false},{"in":"query","name":"tag","required":false},{"in":"query","name":"available","required":false},{"in":"query","name":"price_min","required":false},{"in":"query","name":"price_max","required":false},{"in":"query","name":"currency","required":false},{"in":"query","name":"sort","required":false},{"in":"query","name":"limit","required":false},{"in":"query","name":"cursor","required":false}].map((item) => Object.freeze(item))),
    body: false,
    security: Object.freeze([{"publishableKey":[]}]),
    successStatuses: Object.freeze([200]),
  }),
});

export function createStorefrontClient(options) {
  const invoke = createCaller({ ...options, operations: OPERATIONS });
  return Object.freeze({
    listProducts: (input = {}, init = {}) => invoke("listProducts", input, init),
  });
}

export { StorefrontNetworkError, readSessionToken };

