export interface Finding {
  rule: string;
  message: string;
  line: number;
  column: number;
}
export interface ScanResult {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
  used_capabilities: string[];
  imports: string[];
}
export declare const SDK_PACKAGE: string;
export declare const SCAN_RULES: readonly string[];
export declare const DRIVER_NODE_BUILTINS: readonly string[];
export declare const STORAGE_NODE_BUILTINS: readonly string[];
export declare const SCAN_PROFILES: Readonly<
  Record<string, Readonly<{ allowNode: readonly string[]; allowProcessEnv: boolean }>>
>;
export declare function scan(
  source: string,
  options?: { capabilities?: string[]; allowRelative?: boolean; profile?: 'database-driver' | 'storage' },
): ScanResult;
export declare function formatFinding(finding: Finding, fileName?: string): string;
