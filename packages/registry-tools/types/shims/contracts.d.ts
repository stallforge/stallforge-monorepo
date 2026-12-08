export const DEFAULT_REGISTRY_URL: string;
export function authorMessage(name: string, version: string, bundleSha256: string): Buffer;
export function canonicalIndexBytes(index: unknown): Buffer;
export function parseIndex(bytes: unknown): { ok: true; index: unknown } | { ok: false; errors: string[] };
export function parseCertificate(bytes: unknown): { ok: true; cert: unknown } | { ok: false; errors: string[] };
export function fingerprint(base64: string): string;
export function checkFilePath(filePath: string): boolean;
export const LIMITS: {
  indexBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
};
export const FILE_RULES: {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  pattern: RegExp;
  extensions: readonly string[];
  forbiddenNames: readonly string[];
};
export function verifyChain(input: {
  indexBytes: Buffer | Uint8Array;
  indexSig: string;
  certBytes: Buffer | Uint8Array;
  certSig: string;
  rootKeys: unknown[];
  now: Date;
  lastVersion?: number;
}): { ok: true; index: unknown; cert: unknown; root_key_id: string } | { ok: false; reason: string; detail?: unknown };
export function parseRange(range: string): {
  op: string;
  version: [number, number, number];
};
export function parseVersion(version: string): [number, number, number];
