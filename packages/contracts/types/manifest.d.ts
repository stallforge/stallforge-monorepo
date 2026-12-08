export type Capability =
  | 'data:own'
  | 'events:emit'
  | 'events:subscribe'
  | 'jobs:register'
  | 'settings:read'
  | 'network:fetch'
  | 'network:fetch_dynamic'
  | 'crypto:use'
  | 'audit:write'
  | 'i18n:read'
  | 'numbers:use'
  | 'inbound:use'
  | 'slots:call'
  | 'plugins:call'
  | 'sessions:customer';

export type SlotMode = 'exclusive' | 'multi' | 'fan-out';
export type ColumnType = 'text' | 'integer' | 'bigint_string' | 'boolean' | 'timestamp_iso' | 'json' | 'money';
export type SettingType = 'string' | 'number' | 'boolean' | 'enum' | 'secret' | 'json';

export interface SlotClaim {
  slot: string;
  mode: SlotMode;
  scope_value?: string;
}
export interface Dependency {
  plugin: string;
  range: string;
}
export interface Setting {
  key: string;
  type: SettingType;
  label?: string;
  required?: boolean;
  env?: string;
  values?: string[];
  default?: string | number | boolean | object | unknown[] | null;
}
export interface Policy {
  resource: string;
  operations: string[];
}
export interface Column {
  name: string;
  type: ColumnType;
  nullable?: boolean;
}
export interface TableDeclaration {
  name: string;
  columns: Column[];
  unique?: string[][];
  indexes?: { name?: string; columns: string[] }[];
}
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  handler: string;
  /** `public`, `publishable`, `customer` or `plugin:action`. */
  policy: string;
  /** Relative path of the JSON allow-list; required when policy is `publishable` or `customer`. */
  public_fields?: string;
  /** Publishable GET routes only: resolved by host, with no Origin check. */
  embed?: boolean;
  /** Publishable or customer routes: sends credentialed CORS headers and attaches customer actor when present. */
  credentials?: boolean;
  /** Requests per second per client; publishable or customer routes only. */
  rate_limit?: number;
  /** Publishable GET (non-embed) only: in-process response cache with TTL and event invalidation. */
  cache?: {
    ttl_seconds: number;
    invalidated_by: string[];
  };
  idempotency?: 'required' | 'optional' | 'none';
}
export interface Service {
  name: string;
  handler: string;
}
export interface Screen {
  id: string;
  attach_to: string;
  file: string;
  permission: string;
  title_key?: string;
  icon?: string;
  order?: number;
  feature?: string;
  target?: string;
}
export interface AdminModule {
  id: string;
  module: string;
  attach_to: string;
  permission: string;
  title_key: string;
  icon?: string;
  order?: number;
  feature?: string;
  kit?: string;
  sha256?: string;
}
export interface PaymentOrigins {
  script?: string[];
  frame?: string[];
  connect?: string[];
}
export interface Action {
  id: string;
  label: string;
  scope?: 'settings' | 'screen' | 'global';
  route: string;
  permission: string;
}
export interface EventDeclaration {
  subscribes?: string[];
  emits?: string[];
}
export interface StateMachine {
  add?: string[];
  transitions?: { from: string; to: string }[];
}
export interface Webhook {
  name: string;
  handler: string;
}
export interface Job {
  id: string;
  handler: string;
  cron?: string;
  every_ms?: number;
}

export interface PluginManifest {
  readonly manifest_version: 0;
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly type: string;
  readonly sdk: string;
  readonly entry?: string;
  readonly required?: boolean;
  readonly capabilities: Capability[];
  readonly network?: { domains: string[]; integer_amount_host?: string };
  readonly lock_timeout_ms?: number;
  readonly statement_timeout_ms?: number;
  readonly features?: string[];
  readonly slots?: SlotClaim[];
  readonly dependencies?: Dependency[];
  readonly services?: Service[];
  readonly settings?: Setting[];
  readonly policies?: Policy[];
  readonly tables?: TableDeclaration[];
  readonly routes?: Route[];
  readonly screens?: Screen[];
  readonly admin?: AdminModule[];
  readonly actions?: Action[];
  readonly events?: EventDeclaration;
  readonly states?: Record<string, StateMachine>;
  readonly translations?: Record<string, string>;
  readonly webhooks?: Webhook[];
  readonly jobs?: Job[];
  readonly settings_schema?: string;
  readonly ui_schema?: string;
  readonly payment_origins?: PaymentOrigins;
}

export interface ManifestCheck {
  ok: boolean;
  errors: string[];
  details: { path: string; rule: string; message: string }[];
  manifest: PluginManifest | null;
}
