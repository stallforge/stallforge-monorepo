export function canonicalIndexBytes(index: unknown): Buffer;
export function parseIndex(bytes: unknown): { ok: true; index: unknown } | { ok: false; errors: string[] };
export function parseCertificate(bytes: unknown): { ok: true; cert: unknown } | { ok: false; errors: string[] };
export function fingerprint(base64: string): string;
export function verifyChain(input: {
  indexBytes: Buffer | Uint8Array;
  indexSig: string;
  certBytes: Buffer | Uint8Array;
  certSig: string;
  rootKeys: unknown[];
  now: Date;
  lastVersion?: number;
}): { ok: true; index: unknown; cert: unknown; root_key_id: string } | { ok: false; reason: string; detail?: unknown };
