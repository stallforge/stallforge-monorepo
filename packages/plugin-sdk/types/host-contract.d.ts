export interface Limits {
  timeoutMs: number;
  blockMs: number;
  breakerThreshold: number;
  disposeMs: number;
}
export declare const HOST_LIMITS: Readonly<Limits>;
export declare function resolveLimits(partial?: Partial<Limits>): Readonly<Limits>;
export declare const INSTANCE_METHODS: readonly string[];

export interface LoadResult {
  name: string | null;
  state: 'active' | 'refused';
  code: string | null;
  errors: string[];
}
export interface RouteRequest {
  method?: string;
  path: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  actor?: { type: 'customer'; id: string; session_id?: string };
}
export interface RouteAnswer {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}
export interface AuditEntry {
  plugin: string;
  action: string;
  outcome: string;
  details: unknown;
}
export interface EmittedEvent {
  source: string;
  name: string;
  payload: unknown;
}
type Maybe<T> = T | Promise<T>;
export interface HostInstance {
  load(dir: string): Maybe<LoadResult>;
  unload(name: string): Maybe<{ state: string; errors: string[] }>;
  callHandler(plugin: string, handler: string, input?: unknown): Promise<unknown>;
  callRoute(plugin: string, request: RouteRequest): Promise<RouteAnswer>;
  deliverWebhook(
    plugin: string,
    name: string,
    request: { headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body_text: string }>;
  emitExternal(name: string, payload?: unknown): Promise<{ delivered: number }>;
  runJob(plugin: string, id: string): Promise<unknown>;
  audit(): Maybe<AuditEntry[]>;
  emitted(): Maybe<EmittedEvent[]>;
  setSetting(plugin: string, key: string, value: string | number | boolean): Maybe<void>;
  setSecret(plugin: string, key: string, value: string): Maybe<void>;
  state(plugin: string): Maybe<string>;
  close(): Maybe<void>;
}
export interface HostAdapter {
  name: string;
  create(options?: { limits?: Partial<Limits> }): Maybe<HostInstance>;
}
export interface Guard {
  limits: Readonly<Limits>;
  run<T>(plugin: string, label: string, fn: () => T | Promise<T>): Promise<T>;
  isOpen(plugin: string): boolean;
  snapshot(plugin: string): { open: boolean; reason: string | null; failures: number };
  reset(plugin: string): void;
}
export declare function createGuard(options?: {
  limits?: Partial<Limits>;
  now?: () => number;
  onOpen?: (plugin: string, reason: string) => void;
}): Guard;
export declare function assertAdapter(adapter: unknown): HostAdapter;
export declare function assertInstance(instance: unknown): HostInstance;
export declare function lowerHeaders(headers?: Record<string, unknown>): Record<string, string>;
export declare function matchRoute(template: string, path: string): Record<string, string> | null;
export declare function normalizeRouteRequest(
  request: unknown,
): Required<Omit<RouteRequest, 'actor'>> & Pick<RouteRequest, 'actor'>;
export declare function normalizeRouteAnswer(answer: unknown): RouteAnswer;
export declare function errorAnswer(error: unknown): RouteAnswer;
