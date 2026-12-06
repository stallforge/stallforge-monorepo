export declare const BUNDLE_FORMAT: 1;
export declare const BUNDLE_FILES: {
  readonly bundle: 'index.mjs';
  readonly manifest: 'plugin.json';
  readonly entry: 'registry-entry.json';
};
export declare function sha256(data: string | Uint8Array): string;
export declare function bundleDirName(manifest: { name: string; version: string }): string;
export declare function manifestText(raw: Record<string, unknown>): string;
export interface RegistryEntry {
  format: 1;
  name: string;
  version: string;
  type: string;
  license: string;
  sdk: string;
  capabilities: string[];
  network_domains: string[];
  slots: { slot: string; mode: 'exclusive' | 'multi' | 'fan-out' }[];
  bundle: { file: 'index.mjs'; sha256: string; bytes: number };
  manifest: { file: 'plugin.json'; sha256: string; bytes: number };
  toolchain: { bundler: string; version: string; format: 'esm'; minify: true };
  source_tag: string | null;
}
export declare function registryEntry(input: {
  manifest: Record<string, unknown>;
  bundle: Uint8Array;
  manifestBytes: Uint8Array;
  sourceTag?: string | null;
}): RegistryEntry;
export declare function writeBundle(input: {
  outRoot: string;
  raw: Record<string, unknown>;
  manifest: Record<string, unknown>;
  bundle: Uint8Array;
  sourceTag?: string | null;
  sourceDir?: string | null;
}): { dir: string; entry: RegistryEntry };
export declare function verifyBundle(dir: string): { ok: boolean; problems: string[]; entry: RegistryEntry | null };
