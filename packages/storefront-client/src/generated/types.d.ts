// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.
export type Address = {
  city: string;
  company: string | null;
  country: string;
  first_name: string;
  formatted: string;
  last_name: string;
  line1: string;
  line2: string | null;
  phone: string | null;
  postal_code: string;
  region: string | null;
};
export type AddressInput = {
  city?: string;
  company?: string | null;
  country?: string;
  first_name?: string;
  last_name?: string;
  line1?: string;
  line2?: string | null;
  phone?: string | null;
  postal_code?: string;
  region?: string | null;
};
export type Adjustment = {
  amount: MinorUnits;
  kind: string;
  label: string;
};
export type Cart = {
  adjustments: Array<Adjustment>;
  billing_address: Address | null;
  currency: Currency;
  discount_total: MinorUnits;
  email: string | null;
  id: string;
  lines: Array<CartLine>;
  shipping: MinorUnits;
  shipping_address: Address | null;
  shipping_option_id: string | null;
  subtotal: MinorUnits;
  tax: MinorUnits;
  total: MinorUnits;
};
export type CartLine = {
  line_id: string;
  line_total: MinorUnits;
  quantity: number;
  sku: string;
  title: string;
  unit_price: MinorUnits;
  variant_id: string;
};
export type Category = {
  handle: string;
  id: string;
  name: string;
  parent_id: string | null;
};
export type CheckoutAttempt = {
  amount: MinorUnits | null;
  attempt_id: string;
  client: Record<string, unknown> | null;
  currency: Currency | null;
  state: string;
};
export type CheckoutPolicy = {
  consent_required: boolean;
  marketing_offered: boolean;
  policy_version: string;
  privacy_url: string;
  terms_url: string;
};
export type Collection = {
  handle: string;
  id: string;
  name: string;
};
export type ConsentInput = {
  marketing?: boolean;
  terms: {
    accepted: true;
    policy_version: string;
  };
};
export type Currency = string;
export type Customer = {
  email: string;
  first_name: string | null;
  id: string;
  last_name: string | null;
  marketing_opt_in: boolean;
  phone: string | null;
};
export type CustomerAddress = {
  city: string;
  company: string | null;
  country: string;
  first_name: string;
  formatted: string;
  id: string;
  is_default: boolean;
  last_name: string;
  line1: string;
  line2: string | null;
  phone: string | null;
  postal_code: string;
  region: string | null;
};
export type CustomerAddressInput = {
  city?: string;
  company?: string | null;
  country?: string;
  first_name?: string;
  is_default?: boolean;
  last_name?: string;
  line1?: string;
  line2?: string | null;
  phone?: string | null;
  postal_code?: string;
  region?: string | null;
};
export type CustomerOrder = {
  billing_address: Record<string, unknown> | null;
  currency: Currency;
  discount_code: string | null;
  discount_total: MinorUnits;
  email: string | null;
  fulfillment_state: string;
  id: string;
  lines: Array<CustomerOrderLine>;
  number: string | null;
  payment_state: string;
  placed_at: string | null;
  ship_to: Record<string, unknown> | null;
  shipping_total: MinorUnits;
  state: string;
  subtotal: MinorUnits;
  tax_total: MinorUnits;
  total: MinorUnits;
};
export type CustomerOrderLine = {
  currency: Currency;
  line_total: MinorUnits;
  quantity: number;
  sku: string;
  title: string;
  unit_price: MinorUnits;
};
export type CustomerOrderPage = {
  items: Array<CustomerOrderSummary>;
  next_cursor: string | null;
};
export type CustomerOrderSummary = {
  currency: Currency;
  discount_code: string | null;
  discount_total: MinorUnits;
  fulfillment_state: string;
  id: string;
  number: string | null;
  payment_state: string;
  placed_at: string | null;
  shipping_total: MinorUnits;
  state: string;
  subtotal: MinorUnits;
  tax_total: MinorUnits;
  total: MinorUnits;
};
export type DataExport = {
  account: {
    email_verified_at: string | null;
    password_changed_at: string | null;
  };
  addresses: Array<CustomerAddress>;
  customer: Customer;
  generated_at: string;
  groups: Array<{
      id: string;
      name: string;
    }>;
  orders: Array<CustomerOrderSummary>;
  orders_truncated: boolean;
};
export type DeletionAnswer = {
  status: string;
};
export type DeletionRequestInput = {
  password: string;
};
export type DimensionsDisplay = {
  height: number | null;
  length: number | null;
  unit: string;
  width: number | null;
};
export type ErrorCode = "bad_input" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "payload_too_large" | "rate_limited" | "internal_error" | "unavailable" | "version_conflict" | "precondition_failed" | "filter_not_allowed" | "sort_not_allowed" | "bad_cursor" | "idempotency_key_missing" | "idempotency_key_reuse" | "idempotency_in_flight" | "capability_denied" | "not_plain" | "unknown_plugin" | "unknown_handler" | "unknown_method" | "event_not_declared" | "network_domain_denied" | "network_address_denied" | "network_failed" | "network_timeout" | "bad_response_json" | "secret_not_readable" | "secret_not_set" | "unknown_setting" | "slot_conflict" | "sdk_range_not_supported" | "manifest_invalid" | "handler_failed" | "bad_webhook_response" | "dispose_timeout" | "amount_out_of_range" | "unknown_currency" | "refund_rejected" | "not_configured" | "card_declined" | "not_supported";
export type ErrorEnvelope = {
  error: {
    code: ErrorCode;
    details?: Record<string, unknown> | null;
    message: string;
    request_id?: string;
  };
};
export type MinorUnits = string;
export type OpenAttempt = {
  attempt_id: string;
  code: string | null;
  redirect_url: string | null;
  state: string;
  status: string | null;
};
export type PaymentOriginItem = {
  connect_src: Array<string>;
  font_src: Array<string>;
  frame_src: Array<string>;
  img_src: Array<string>;
  plugin: string;
  script_src: Array<string>;
  style_src: Array<string>;
};
export type PaymentOrigins = {
  combined: {
    connect_src: Array<string>;
    font_src: Array<string>;
    frame_src: Array<string>;
    img_src: Array<string>;
    script_src: Array<string>;
    style_src: Array<string>;
  };
  items: Array<PaymentOriginItem>;
};
export type Product = {
  available: boolean;
  description: string | null;
  handle: string;
  id: string;
  images: Array<string> | null;
  options: Array<ProductOption>;
  price: PublicPrice;
  tags: Array<ProductTag>;
  title: string;
  unit_system: "metric" | "imperial";
  variants: Array<ProductVariant>;
};
export type ProductOption = {
  name: string;
  values: Array<string>;
};
export type ProductPage = {
  items: Array<Product>;
  next_cursor: string | null;
};
export type ProductTag = {
  handle: string;
  id: string;
  name: string;
};
export type ProductVariant = {
  dimensions_display: DimensionsDisplay | null;
  id: string;
  options: Record<string, string> | null;
  price: MinorUnits | null;
  requires_shipping: boolean;
  sku: string;
  weight_display: WeightDisplay;
};
export type PromotionApplied = {
  code: string;
  label: string;
  type: string;
};
export type PromotionRemoved = {
  removed: boolean;
};
export type PublicOrder = {
  currency: Currency;
  id: string;
  number: string | null;
  payment_state: string;
  shipping_total: MinorUnits;
  state: string;
  subtotal: MinorUnits;
  tax_total: MinorUnits;
  total: MinorUnits;
};
export type PublicPrice = {
  currency: Currency;
  max: MinorUnits;
  min: MinorUnits;
} | null;
export type Redirect = {
  redirect: {
    from: string;
    handle: string;
    id: string;
    kind: string;
  };
};
export type Region = {
  code: string;
  name: string;
};
export type RegisterInput = {
  email: string;
  first_name?: string;
  last_name?: string;
  locale?: string;
  marketing_opt_in?: boolean;
  password: string;
  phone?: string;
};
export type SearchPage = {
  items: Array<Product>;
  next_cursor: string | null;
  truncated: boolean;
};
export type ShippingOption = {
  amount: MinorUnits;
  currency: Currency;
  label: string | null;
  rate_id: string;
};
export type SignInAnswer = {
  cart?: {
    id: string;
    merged_count: number;
  };
  cart_merge: string;
  customer: Customer;
};
export type SignInInput = {
  customer_cart_id?: string;
  email: string;
  guest_cart_id?: string;
  password: string;
};
export type WeightDisplay = {
  unit: string;
  value: number;
};
export type GetMeInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type UpdateMeInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  first_name?: string | null;
  last_name?: string | null;
  marketing_opt_in?: boolean;
  phone?: string | null;
};
};
export type ListAddressesInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type CreateAddressInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: CustomerAddressInput;
};
export type DeleteAddressInput = {
  id: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type UpdateAddressInput = {
  id: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: CustomerAddressInput;
};
export type ClaimGuestOrdersInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type RequestDeletionInput = {
  "Idempotency-Key": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: DeletionRequestInput;
};
export type ExportMyDataInput = {
  "Idempotency-Key": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type ListMyOrdersInput = {
  limit?: number;
  cursor?: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type GetMyOrderInput = {
  id: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type RegisterCustomerInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: RegisterInput;
};
export type RequestEmailVerificationInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type RequestPasswordResetInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  email: string;
};
};
export type ResetPasswordInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  password: string;
  token: string;
};
};
export type SignInInput = {
  "X-Cart-Token"?: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: SignInInput;
};
export type SignOutInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type VerifyEmailInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  token: string;
};
};
export type CreateCartInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  country: string;
  currency: Currency;
  region?: string;
};
};
export type GetCartInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type SetCartAddressesInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  billing_address?: AddressInput | null;
  email?: string | null;
  shipping_address?: AddressInput | null;
};
};
export type RemoveCartLineInput = {
  id: string;
  variant_id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type SetCartLineInput = {
  id: string;
  variant_id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  quantity: number;
};
};
export type SetCartShippingOptionInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  option_id: string;
};
};
export type ListShippingOptionsInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type SearchProductsInput = {
  q: string;
  limit?: number;
  cursor?: string;
  currency?: Currency;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type ListCategoriesInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type ListCollectionsInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type GetCollectionByHandleInput = {
  handle: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type ListProductsInput = {
  category?: string;
  collection?: string;
  tag?: string;
  available?: "true" | "false";
  price_min?: MinorUnits;
  price_max?: MinorUnits;
  currency?: Currency;
  sort?: "newest" | "title" | "price_asc" | "price_desc";
  limit?: number;
  cursor?: string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type GetProductByHandleInput = {
  handle: string;
  currency?: Currency;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type GetProductInput = {
  id: string;
  currency?: Currency;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type CheckoutInput = {
  "Idempotency-Key": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  cart_id: string;
  consent?: ConsentInput;
  payment?: {
    provider: string;
  };
  payments?: Array<{
      amount?: MinorUnits | null;
      provider: string;
    }>;
};
};
export type CompleteCheckoutInput = {
  "Idempotency-Key": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  attempt_id: string;
  payment: {
    provider_payload?: Record<string, string>;
    token?: string;
  };
};
};
export type GetCheckoutPolicyInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type StartCheckoutInput = {
  "Idempotency-Key": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  cart_id: string;
  consent?: ConsentInput;
  payment: {
    provider: string;
  };
};
};
export type LookupOrderInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  email: string;
  number: string;
};
};
export type GetPaymentOriginsInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type RemovePromotionInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};
export type ApplyPromotionInput = {
  id: string;
  "X-Cart-Token": string;
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
  body?: {
  code: string;
};
};
export type ListRegionsInput = {
  cartToken?: string;
  customerSession?: string;
  idempotencyKey?: string;
};

