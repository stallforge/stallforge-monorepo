export interface CommandContext {
  cwd: string;
  out(line: string): void;
  err(line: string): void;
  signal?: AbortSignal;
}
export interface PluginCheck {
  name: string;
  raw: Record<string, unknown> | null;
  manifest: Record<string, unknown> | null;
  errors: string[];
  warnings: string[];
  bundle: Buffer | null;
  used: string[];
}
export declare function cliVersion(): string;
export declare function run(argv: string[], context?: Partial<CommandContext>): Promise<number>;
export declare function checkPlugin(dir: string, options?: { builds?: number }): Promise<PluginCheck>;
export declare function readManifest(dir: string): {
  name: string;
  raw: Record<string, unknown> | null;
  manifest: Record<string, unknown> | null;
  errors: string[];
};
