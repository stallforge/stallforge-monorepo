import type { HostAdapter } from './host-contract.d.ts';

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
export declare function createTestkitAdapter(): HostAdapter;
