// Generated from the storefront OpenAPI document. Run npm run generate in packages/storefront-client to rewrite.
export type Currency = string;
export type DimensionsDisplay = {
  unit: string;
  length: number | null;
  width: number | null;
  height: number | null;
};
export type ErrorCode = "bad_input" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "payload_too_large" | "rate_limited" | "internal_error" | "unavailable" | "version_conflict" | "precondition_failed" | "filter_not_allowed" | "sort_not_allowed" | "bad_cursor" | "idempotency_key_missing" | "idempotency_key_reuse" | "idempotency_in_flight" | "capability_denied" | "not_plain" | "unknown_plugin" | "unknown_handler" | "unknown_method" | "event_not_declared" | "network_domain_denied" | "network_address_denied" | "network_failed" | "network_timeout" | "bad_response_json" | "secret_not_readable" | "secret_not_set" | "unknown_setting" | "slot_conflict" | "sdk_range_not_supported" | "manifest_invalid" | "handler_failed" | "bad_webhook_response" | "dispose_timeout" | "amount_out_of_range" | "unknown_currency" | "refund_rejected" | "not_configured" | "card_declined" | "not_supported";
export type ErrorEnvelope = {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown> | null;
    request_id?: string;
  };
};
export type MinorUnits = string;
export type Product = {
  id: string;
  title: string;
  handle: string;
  description: string | null;
  images: Array<string> | null;
  unit_system: "metric" | "imperial";
  tags: Array<ProductTag>;
  options: Array<ProductOption>;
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
  id: string;
  handle: string;
  name: string;
};
export type ProductVariant = {
  id: string;
  sku: string;
  options: Record<string, string> | null;
  requires_shipping: boolean;
  weight_display: WeightDisplay;
  dimensions_display: DimensionsDisplay | null;
};
export type WeightDisplay = {
  value: number;
  unit: string;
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

