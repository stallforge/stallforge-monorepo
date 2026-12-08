// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.

import type { ErrorEnvelope } from './types.js';

export type StorefrontSuccess<T> = { ok: true; status: number; body: T; headers: Headers };
export type StorefrontFailure = { ok: false; status: number; error: ErrorEnvelope['error']; headers: Headers };

export type GetMeResult =
  | (StorefrontSuccess<{
  customer: Customer;
  email_verified: boolean;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type GetMeInput = import('./types.js').GetMeInput;

export type UpdateMeResult =
  | (StorefrontSuccess<{
  customer: Customer;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type UpdateMeInput = import('./types.js').UpdateMeInput;

export type ListAddressesResult =
  | (StorefrontSuccess<{
  items: Array<CustomerAddress>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type ListAddressesInput = import('./types.js').ListAddressesInput;

export type CreateAddressResult =
  | (StorefrontSuccess<{
  address: CustomerAddress;
}> & { status: 201 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type CreateAddressInput = import('./types.js').CreateAddressInput;

export type DeleteAddressResult =
  | (StorefrontSuccess<{
  deleted: boolean;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 });
export type DeleteAddressInput = import('./types.js').DeleteAddressInput;

export type UpdateAddressResult =
  | (StorefrontSuccess<{
  address: CustomerAddress;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 });
export type UpdateAddressInput = import('./types.js').UpdateAddressInput;

export type ClaimGuestOrdersResult =
  | (StorefrontSuccess<{
  claimed_count: number;
  order_ids: Array<string>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type ClaimGuestOrdersInput = import('./types.js').ClaimGuestOrdersInput;

export type RequestDeletionResult =
  | (StorefrontSuccess<DeletionAnswer> & { status: 202 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type RequestDeletionInput = import('./types.js').RequestDeletionInput;

export type ExportMyDataResult =
  | (StorefrontSuccess<DataExport> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ExportMyDataInput = import('./types.js').ExportMyDataInput;

export type ListMyOrdersResult =
  | (StorefrontSuccess<CustomerOrderPage> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type ListMyOrdersInput = import('./types.js').ListMyOrdersInput;

export type GetMyOrderResult =
  | (StorefrontSuccess<{
  order: CustomerOrder;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 });
export type GetMyOrderInput = import('./types.js').GetMyOrderInput;

export type RegisterCustomerResult =
  | (StorefrontSuccess<{
  email_verification_required: boolean;
  ok: boolean;
}> & { status: 202 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type RegisterCustomerInput = import('./types.js').RegisterCustomerInput;

export type RequestEmailVerificationResult =
  | (StorefrontSuccess<{
  ok: boolean;
}> & { status: 202 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type RequestEmailVerificationInput = import('./types.js').RequestEmailVerificationInput;

export type RequestPasswordResetResult =
  | (StorefrontSuccess<{
  ok: boolean;
}> & { status: 202 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type RequestPasswordResetInput = import('./types.js').RequestPasswordResetInput;

export type ResetPasswordResult =
  | (StorefrontSuccess<{
  ok: boolean;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ResetPasswordInput = import('./types.js').ResetPasswordInput;

export type SignInResult =
  | (StorefrontSuccess<SignInAnswer> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type SignInInput = import('./types.js').SignInInput;

export type SignOutResult =
  | (StorefrontSuccess<{
  ok: boolean;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 401 })
  | (StorefrontFailure & { status: 403 });
export type SignOutInput = import('./types.js').SignOutInput;

export type VerifyEmailResult =
  | (StorefrontSuccess<{
  already_verified: boolean;
  verified: boolean;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type VerifyEmailInput = import('./types.js').VerifyEmailInput;

export type CreateCartResult =
  | (StorefrontSuccess<Cart> & { status: 201 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type CreateCartInput = import('./types.js').CreateCartInput;

export type GetCartResult =
  | (StorefrontSuccess<Cart> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type GetCartInput = import('./types.js').GetCartInput;

export type SetCartAddressesResult =
  | (StorefrontSuccess<Cart> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 });
export type SetCartAddressesInput = import('./types.js').SetCartAddressesInput;

export type RemoveCartLineResult =
  | (StorefrontSuccess<Cart> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type RemoveCartLineInput = import('./types.js').RemoveCartLineInput;

export type SetCartLineResult =
  | (StorefrontSuccess<Cart> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 });
export type SetCartLineInput = import('./types.js').SetCartLineInput;

export type SetCartShippingOptionResult =
  | (StorefrontSuccess<Cart> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 });
export type SetCartShippingOptionInput = import('./types.js').SetCartShippingOptionInput;

export type ListShippingOptionsResult =
  | (StorefrontSuccess<{
  options: Array<ShippingOption>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type ListShippingOptionsInput = import('./types.js').ListShippingOptionsInput;

export type SearchProductsResult =
  | (StorefrontSuccess<SearchPage> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type SearchProductsInput = import('./types.js').SearchProductsInput;

export type ListCategoriesResult =
  | (StorefrontSuccess<{
  items: Array<Category>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ListCategoriesInput = import('./types.js').ListCategoriesInput;

export type ListCollectionsResult =
  | (StorefrontSuccess<{
  items: Array<Collection>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ListCollectionsInput = import('./types.js').ListCollectionsInput;

export type GetCollectionByHandleResult =
  | (StorefrontSuccess<Collection> & { status: 200 })
  | (StorefrontSuccess<Redirect> & { status: 301 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type GetCollectionByHandleInput = import('./types.js').GetCollectionByHandleInput;

export type ListProductsResult =
  | (StorefrontSuccess<ProductPage> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ListProductsInput = import('./types.js').ListProductsInput;

export type GetProductByHandleResult =
  | (StorefrontSuccess<Product> & { status: 200 })
  | (StorefrontSuccess<Redirect> & { status: 301 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type GetProductByHandleInput = import('./types.js').GetProductByHandleInput;

export type GetProductResult =
  | (StorefrontSuccess<Product> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type GetProductInput = import('./types.js').GetProductInput;

export type CheckoutResult =
  | (StorefrontSuccess<PublicOrder> & { status: 201 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 })
  | (StorefrontFailure & { status: 503 });
export type CheckoutInput = import('./types.js').CheckoutInput;

export type CompleteCheckoutResult =
  | (StorefrontSuccess<PublicOrder> & { status: 201 })
  | (StorefrontSuccess<OpenAttempt> & { status: 202 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 })
  | (StorefrontFailure & { status: 503 });
export type CompleteCheckoutInput = import('./types.js').CompleteCheckoutInput;

export type GetCheckoutPolicyResult =
  | (StorefrontSuccess<CheckoutPolicy> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type GetCheckoutPolicyInput = import('./types.js').GetCheckoutPolicyInput;

export type StartCheckoutResult =
  | (StorefrontSuccess<CheckoutAttempt> & { status: 201 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 })
  | (StorefrontFailure & { status: 503 });
export type StartCheckoutInput = import('./types.js').StartCheckoutInput;

export type LookupOrderResult =
  | (StorefrontSuccess<PublicOrder> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type LookupOrderInput = import('./types.js').LookupOrderInput;

export type GetPaymentOriginsResult =
  | (StorefrontSuccess<PaymentOrigins> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type GetPaymentOriginsInput = import('./types.js').GetPaymentOriginsInput;

export type RemovePromotionResult =
  | (StorefrontSuccess<PromotionRemoved> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 429 });
export type RemovePromotionInput = import('./types.js').RemovePromotionInput;

export type ApplyPromotionResult =
  | (StorefrontSuccess<PromotionApplied> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 404 })
  | (StorefrontFailure & { status: 409 })
  | (StorefrontFailure & { status: 429 });
export type ApplyPromotionInput = import('./types.js').ApplyPromotionInput;

export type ListRegionsResult =
  | (StorefrontSuccess<{
  items: Array<Region>;
}> & { status: 200 })
  | (StorefrontFailure & { status: 400 })
  | (StorefrontFailure & { status: 403 })
  | (StorefrontFailure & { status: 429 });
export type ListRegionsInput = import('./types.js').ListRegionsInput;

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
  getMe: (input?: GetMeInput, init?: { signal?: AbortSignal }) => Promise<GetMeResult>;
  updateMe: (input?: UpdateMeInput, init?: { signal?: AbortSignal }) => Promise<UpdateMeResult>;
  listAddresses: (input?: ListAddressesInput, init?: { signal?: AbortSignal }) => Promise<ListAddressesResult>;
  createAddress: (input?: CreateAddressInput, init?: { signal?: AbortSignal }) => Promise<CreateAddressResult>;
  deleteAddress: (input?: DeleteAddressInput, init?: { signal?: AbortSignal }) => Promise<DeleteAddressResult>;
  updateAddress: (input?: UpdateAddressInput, init?: { signal?: AbortSignal }) => Promise<UpdateAddressResult>;
  claimGuestOrders: (input?: ClaimGuestOrdersInput, init?: { signal?: AbortSignal }) => Promise<ClaimGuestOrdersResult>;
  requestDeletion: (input?: RequestDeletionInput, init?: { signal?: AbortSignal }) => Promise<RequestDeletionResult>;
  exportMyData: (input?: ExportMyDataInput, init?: { signal?: AbortSignal }) => Promise<ExportMyDataResult>;
  listMyOrders: (input?: ListMyOrdersInput, init?: { signal?: AbortSignal }) => Promise<ListMyOrdersResult>;
  getMyOrder: (input?: GetMyOrderInput, init?: { signal?: AbortSignal }) => Promise<GetMyOrderResult>;
  registerCustomer: (input?: RegisterCustomerInput, init?: { signal?: AbortSignal }) => Promise<RegisterCustomerResult>;
  requestEmailVerification: (input?: RequestEmailVerificationInput, init?: { signal?: AbortSignal }) => Promise<RequestEmailVerificationResult>;
  requestPasswordReset: (input?: RequestPasswordResetInput, init?: { signal?: AbortSignal }) => Promise<RequestPasswordResetResult>;
  resetPassword: (input?: ResetPasswordInput, init?: { signal?: AbortSignal }) => Promise<ResetPasswordResult>;
  signIn: (input?: SignInInput, init?: { signal?: AbortSignal }) => Promise<SignInResult>;
  signOut: (input?: SignOutInput, init?: { signal?: AbortSignal }) => Promise<SignOutResult>;
  verifyEmail: (input?: VerifyEmailInput, init?: { signal?: AbortSignal }) => Promise<VerifyEmailResult>;
  createCart: (input?: CreateCartInput, init?: { signal?: AbortSignal }) => Promise<CreateCartResult>;
  getCart: (input?: GetCartInput, init?: { signal?: AbortSignal }) => Promise<GetCartResult>;
  setCartAddresses: (input?: SetCartAddressesInput, init?: { signal?: AbortSignal }) => Promise<SetCartAddressesResult>;
  removeCartLine: (input?: RemoveCartLineInput, init?: { signal?: AbortSignal }) => Promise<RemoveCartLineResult>;
  setCartLine: (input?: SetCartLineInput, init?: { signal?: AbortSignal }) => Promise<SetCartLineResult>;
  setCartShippingOption: (input?: SetCartShippingOptionInput, init?: { signal?: AbortSignal }) => Promise<SetCartShippingOptionResult>;
  listShippingOptions: (input?: ListShippingOptionsInput, init?: { signal?: AbortSignal }) => Promise<ListShippingOptionsResult>;
  searchProducts: (input?: SearchProductsInput, init?: { signal?: AbortSignal }) => Promise<SearchProductsResult>;
  listCategories: (input?: ListCategoriesInput, init?: { signal?: AbortSignal }) => Promise<ListCategoriesResult>;
  listCollections: (input?: ListCollectionsInput, init?: { signal?: AbortSignal }) => Promise<ListCollectionsResult>;
  getCollectionByHandle: (input?: GetCollectionByHandleInput, init?: { signal?: AbortSignal }) => Promise<GetCollectionByHandleResult>;
  listProducts: (input?: ListProductsInput, init?: { signal?: AbortSignal }) => Promise<ListProductsResult>;
  getProductByHandle: (input?: GetProductByHandleInput, init?: { signal?: AbortSignal }) => Promise<GetProductByHandleResult>;
  getProduct: (input?: GetProductInput, init?: { signal?: AbortSignal }) => Promise<GetProductResult>;
  checkout: (input?: CheckoutInput, init?: { signal?: AbortSignal }) => Promise<CheckoutResult>;
  completeCheckout: (input?: CompleteCheckoutInput, init?: { signal?: AbortSignal }) => Promise<CompleteCheckoutResult>;
  getCheckoutPolicy: (input?: GetCheckoutPolicyInput, init?: { signal?: AbortSignal }) => Promise<GetCheckoutPolicyResult>;
  startCheckout: (input?: StartCheckoutInput, init?: { signal?: AbortSignal }) => Promise<StartCheckoutResult>;
  lookupOrder: (input?: LookupOrderInput, init?: { signal?: AbortSignal }) => Promise<LookupOrderResult>;
  getPaymentOrigins: (input?: GetPaymentOriginsInput, init?: { signal?: AbortSignal }) => Promise<GetPaymentOriginsResult>;
  removePromotion: (input?: RemovePromotionInput, init?: { signal?: AbortSignal }) => Promise<RemovePromotionResult>;
  applyPromotion: (input?: ApplyPromotionInput, init?: { signal?: AbortSignal }) => Promise<ApplyPromotionResult>;
  listRegions: (input?: ListRegionsInput, init?: { signal?: AbortSignal }) => Promise<ListRegionsResult>;
};

export declare class StorefrontNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown });
}
export declare function readSessionToken(headers: Headers): string | null;

