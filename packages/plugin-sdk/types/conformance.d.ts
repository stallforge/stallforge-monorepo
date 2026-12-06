import type { HostAdapter } from './host-contract.d.ts';
import type { NetworkOption } from './slot-suites.d.ts';

export declare const CONFORMANCE_GROUPS: readonly string[];
export interface ConformanceResult {
  group: string;
  id: string;
  status: 'pass' | 'fail' | 'skipped';
  message: string;
  ms?: number;
}
export declare function runHostConformance(
  adapter: HostAdapter,
  options?: {
    skip?: Record<string, string>;
    only?: string[] | null;
    onlyCases?: string | string[] | null;
  },
): Promise<{ adapter: string; results: ConformanceResult[]; ok: boolean }>;
export interface TestkitCreateOptions {
  limits?: Record<string, unknown>;
  numberSeries?: Array<{
    name: string;
    prefix?: string;
    include_year: boolean;
    pad_width: number;
    start: number;
    scope_level: 'store' | 'tenant';
  }>;
  // A fake provider for the plugins' outbound calls.
  network?: NetworkOption;
}
export interface TestkitHost {
  load(dir: string): Promise<{ name: string | null; state: string; code: string | null; errors: string[] }>;
  unload(name: string): Promise<{ state: string; errors: string[] }>;
  close(): Promise<void>;
  callRoute(
    plugin: string,
    request: unknown,
  ): Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;
  callHandler(plugin: string, handler: string, input: unknown): Promise<unknown>;
  deliverWebhook(
    plugin: string,
    name: string,
    request: { headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body_text: string }>;
  setSetting(plugin: string, key: string, value: string | number | boolean): void;
  setSecret(plugin: string, key: string, value: string): void;
  emitted(): Array<{ source: string; name: string; payload: unknown }>;
}
export interface TestkitAdapter {
  name: string;
  create(options?: TestkitCreateOptions): Promise<TestkitHost>;
}
export declare function createTestkitAdapter(): TestkitAdapter;
