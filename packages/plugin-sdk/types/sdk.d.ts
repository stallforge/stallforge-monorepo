import type {
  AdjustInput,
  BatchInput,
  BatchResult,
  DeleteInput,
  GetInput,
  InsertIfAbsentInput,
  InsertIfAbsentResult,
  InsertInput,
  ListInput,
  ListResult,
  PlainError,
  Row,
  UpdateInput,
} from '#contracts/types/data-api';
import type { PluginManifest } from '#contracts/types/manifest';
import type { AllocateInput, AllocateResult, VoidInput, VoidResult } from '#contracts/types/numbers';

export type { PlainError, PluginManifest };

export type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain };

export interface DataArea {
  get(input: GetInput): Promise<Row>;
  list(input: ListInput): Promise<ListResult>;
  insert(input: InsertInput): Promise<Row>;
  insert_if_absent(input: InsertIfAbsentInput): Promise<InsertIfAbsentResult>;
  update(input: UpdateInput): Promise<Row>;
  delete(input: DeleteInput): Promise<{ deleted: true }>;
  batch(input: BatchInput): Promise<BatchResult>;
  adjust(input: AdjustInput): Promise<Row>;
}

export interface NumbersArea {
  allocate(input: AllocateInput): Promise<AllocateResult>;
  void(input: VoidInput): Promise<VoidResult>;
}

export interface InboundArea {
  /** Claims a provider event once for this plugin and store. The first call answers `first: true`, later calls `false`. */
  once(input: { event_id: string }): Promise<{ first: boolean }>;
}

export interface EventsArea {
  emit(name: string, payload?: Plain): Promise<{ delivered: number }>;
  on(name: string, handler: string): Promise<null>;
}

export type JobSchedule = { cron: string } | { every_ms: number };
export interface JobsArea {
  register(id: string, schedule: JobSchedule): Promise<null>;
  cancel(id: string): Promise<null>;
}

export interface SettingsArea {
  get(key: string): Promise<string | number | boolean | null>;
}

export interface FetchInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeout_ms?: number;
  response?: 'text' | 'json';
}
export interface FetchResult {
  status: number;
  headers: Record<string, string>;
  body_text: string;
  json?: Plain;
}
export interface NetworkArea {
  fetch(url: string, init?: FetchInit): Promise<FetchResult>;
}

export type DataBytes = { data_text: string; data_base64?: never } | { data_base64: string; data_text?: never };
export interface CryptoArea {
  hmac(input: DataBytes & { secret: string; encoding?: 'hex' | 'base64' }): Promise<string>;
  random_bytes(input: { length: number }): Promise<string>;
  sha256(input: DataBytes): Promise<string>;
  compare(input: { a: string; b: string }): Promise<boolean>;
  password_hash(input: { password: string }): Promise<{ hash: string }>;
  password_verify(input: { password: string; hash: string }): Promise<{ ok: boolean; needs_rehash: boolean }>;
}

export interface AuditArea {
  record(input: { action: string; target?: string; details?: Plain }): Promise<{ recorded: true }>;
}

export interface I18nArea {
  translate(key: string, options?: { locale?: string; vars?: Record<string, string | number> }): Promise<string>;
}

export interface SlotsCallInput {
  slot: string;
  handler: string;
  input?: Plain;
  provider?: string;
}

export interface PluginsCallInput {
  plugin: string;
  service: string;
  input?: Plain;
}

export interface SlotsArea {
  call(input: SlotsCallInput): Promise<Plain>;
}

export interface PluginsArea {
  call(input: PluginsCallInput): Promise<Plain>;
}

export interface StatesListResult {
  states: string[];
  transitions: { from: string; to: string }[];
}

export interface StatesCheckInput {
  dimension: string;
  from: string;
  to: string;
}

export interface StatesArea {
  list(dimension: string): Promise<StatesListResult>;
  check(input: StatesCheckInput): Promise<{ allowed: true }>;
}

export interface SessionsArea {
  issue_customer(input: {
    customer_id: string;
    ttl_seconds?: number;
  }): Promise<{ session_id: string; set_cookie: string; expires_at: string }>;
  revoke_customer(
    input: { session_id: string } | { customer_id: string; except_session_id?: string },
  ): Promise<{ revoked: number; clear_cookie: string }>;
}

export interface Sdk {
  readonly data: DataArea;
  readonly numbers: NumbersArea;
  readonly inbound: InboundArea;
  readonly events: EventsArea;
  readonly jobs: JobsArea;
  readonly settings: SettingsArea;
  readonly network: NetworkArea;
  readonly crypto: CryptoArea;
  readonly audit: AuditArea;
  readonly i18n: I18nArea;
  readonly slots: SlotsArea;
  readonly plugins: PluginsArea;
  readonly states: StatesArea;
  readonly sessions: SessionsArea;
}

export interface PluginContext {
  readonly sdk: Sdk;
  readonly plugin: { readonly name: string; readonly version: string };
}

export interface PluginModule {
  activate(ctx: PluginContext): Promise<void>;
  dispose?(): Promise<void>;
}

export type Handler = (input: Record<string, Plain>, ctx: PluginContext) => Promise<Plain>;
export type Handlers = Record<string, Handler>;

export interface WebhookRequest {
  headers: Record<string, string>;
  body_text: string;
  body_base64: string;
}
export interface WebhookResponse {
  status: number;
  body_text: string;
}
