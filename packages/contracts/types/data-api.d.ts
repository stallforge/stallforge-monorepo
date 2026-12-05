export type ErrorCode =
  | 'bad_input'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'payload_too_large'
  | 'rate_limited'
  | 'internal_error'
  | 'unavailable'
  | 'version_conflict'
  | 'precondition_failed'
  | 'filter_not_allowed'
  | 'sort_not_allowed'
  | 'bad_cursor'
  | 'idempotency_key_missing'
  | 'idempotency_key_reuse'
  | 'idempotency_in_flight'
  | 'capability_denied'
  | 'not_plain'
  | 'unknown_plugin'
  | 'unknown_handler'
  | 'unknown_method'
  | 'event_not_declared'
  | 'network_domain_denied'
  | 'network_address_denied'
  | 'network_failed'
  | 'network_timeout'
  | 'bad_response_json'
  | 'secret_not_readable'
  | 'secret_not_set'
  | 'unknown_setting'
  | 'slot_conflict'
  | 'sdk_range_not_supported'
  | 'manifest_invalid'
  | 'handler_failed'
  | 'bad_webhook_response'
  | 'dispose_timeout'
  | 'amount_out_of_range'
  | 'unknown_currency'
  | 'refund_rejected'
  | 'not_configured'
  | 'card_declined'
  | 'not_supported';

export interface PlainError {
  code: ErrorCode;
  message: string;
  details: Record<string, unknown> | null;
}

export type ColumnValue = string | number | boolean | null | Record<string, unknown> | unknown[];

export interface Row {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  [column: string]: ColumnValue;
}

export type Scalar = string | number | boolean | null;
export type Filter =
  | Scalar
  | { eq?: Scalar; ne?: Scalar; gt?: Scalar; gte?: Scalar; lt?: Scalar; lte?: Scalar; in?: Scalar[] };

export interface GetInput {
  table: string;
  id: string;
  fields?: string[];
}
export interface ListInput {
  table: string;
  where?: Record<string, Filter>;
  order_by?: { column: string; direction?: 'asc' | 'desc' };
  fields?: string[];
  limit?: number;
  cursor?: string | null;
}
export interface ListResult {
  items: Row[];
  next_cursor: string | null;
}
export interface InsertInput {
  table: string;
  row: Record<string, ColumnValue>;
}
export interface InsertIfAbsentInput extends InsertInput {
  key: string[];
}
export interface InsertIfAbsentResult {
  inserted: boolean;
  row: Row;
}
export interface UpdateInput {
  table: string;
  id: string;
  patch: Record<string, ColumnValue>;
  expected_version: number;
}
export interface DeleteInput {
  table: string;
  id: string;
  expected_version?: number;
}
export interface AdjustGuard {
  field: string;
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte';
  value: Scalar;
}
export interface AdjustInput {
  table: string;
  id: string;
  require?: AdjustGuard[];
  add?: Record<string, number | string>;
  set?: Record<string, ColumnValue>;
}
export type BatchOperation =
  | ({ op: 'insert' } & InsertInput)
  | ({ op: 'insert_if_absent' } & InsertIfAbsentInput)
  | ({ op: 'update' } & UpdateInput)
  | ({ op: 'delete' } & DeleteInput)
  | ({ op: 'adjust' } & AdjustInput);
export type Precondition =
  | { kind: 'row_exists'; table: string; id: string }
  | { kind: 'row_absent'; table: string; key: Record<string, Scalar> }
  | { kind: 'version_is'; table: string; id: string; version: number };
export interface BatchInput {
  operations: BatchOperation[];
  preconditions?: Precondition[];
}
export interface BatchResult {
  results: (Row | InsertIfAbsentResult | { deleted: true })[];
}
export interface ErrorEnvelope {
  error: { code: string; message: string; details?: Record<string, unknown> | null; request_id?: string };
}
