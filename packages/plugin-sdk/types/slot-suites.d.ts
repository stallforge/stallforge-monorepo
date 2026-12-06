export interface CaseResult {
  id: string;
  status: 'pass' | 'fail' | 'not_run';
  message: string;
}
export interface Suite {
  slot: string;
  mode: string;
  scope: string | null;
  contractVersion: string;
  status: string;
  handlers: string[] | null;
  shape: unknown;
  cases: unknown[];
  extraCases: { id: string; run(context: unknown): Promise<void> }[];
}
export interface SuiteOptions {
  afterLoad?(loaded: unknown, fixture: unknown): void | Promise<void>;
  // Merged under each case input after the shape check; a key the case sets is never replaced.
  inputDefaults?: Record<string, unknown>;
  scanProfile?: string;
  // Core plugins may stay multi-file in source; published community bundles stay one file.
  allowRelative?: boolean;
  // A fake provider for the plugin's outbound calls, handed to the host of every case.
  network?: NetworkOption;
}
export interface NetworkOption {
  fetchImpl?: (url: URL, init: RequestInit) => Promise<Response>;
  allowLoopback?: boolean;
}
export declare function defineSuite(slot: string): Suite;
export declare function runHostCases(suite: Suite): Promise<CaseResult[]>;
export declare function runPluginCases(suite: Suite, dir: string, options?: SuiteOptions): Promise<CaseResult[]>;
export declare function runSlotSuite(
  slot: string,
  dir: string,
  options?: SuiteOptions,
): Promise<{ slot: string; ok: boolean; results: (CaseResult & { part: 'host' | 'plugin' })[] }>;
