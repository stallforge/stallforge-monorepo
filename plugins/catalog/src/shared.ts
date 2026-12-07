import type { Plain } from '#sdk';

export type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

export const fail = (code: string, message: string, details?: Plain) =>
  Object.assign(new Error(message), { code, details });

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

export function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function requiredBool(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw fail('bad_input', `${label} must be a boolean`);
  return value;
}

/** Non-negative integer only — decimals and unit-suffixed strings are refused. */
export function strictInt(value: unknown, label: string, fallback?: number): number {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    throw fail('bad_input', `${label} is required`);
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  throw fail('bad_input', `${label} must be a non-negative integer`);
}

export function moneyOf(value: unknown, label = 'amount'): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) {
    throw fail('bad_input', `${label} must be a digit string of minor units`);
  }
  return value;
}

const HANDLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = new Set(['draft', 'published', 'archived']);

export function handleOf(value: unknown): string {
  const handle = textOf(value, 'handle');
  if (!HANDLE_RE.test(handle)) {
    throw fail('bad_input', 'handle must be lowercase letters, digits and hyphens');
  }
  return handle;
}

export function statusOf(value: unknown, fallback: string): string {
  const status = typeof value === 'string' && value !== '' ? value : fallback;
  if (!STATUSES.has(status)) {
    throw fail('bad_input', 'status must be draft, published or archived');
  }
  return status;
}

export function imagesOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail('bad_input', 'images must be a list of file ids');
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw fail('bad_input', `images[${index}] must be a non-empty file id`);
    }
    return item.trim();
  });
}

export function descriptionOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fail('bad_input', 'description must be plain text or Markdown');
  if (value.includes('<')) {
    throw fail('bad_input', 'description must be plain text or Markdown, without HTML tags', {
      reason: 'description_format_invalid',
    });
  }
  return value;
}

export function optionsOf(value: unknown, label: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  const row = asRecord(value);
  if (row === null) throw fail('bad_input', `${label} must be an object`);
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(row)) {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw fail('bad_input', `${label}.${key} must be a non-empty string`);
    }
    out[key] = raw.trim();
  }
  return out;
}

/** Announce a successful catalog write so storefront caches can drop. */
export async function announceChanged(
  ctx: { sdk: { events: { emit: (name: string, payload?: Plain) => Promise<unknown> } } },
  kind: string,
  id: string,
) {
  await ctx.sdk.events.emit('catalog.changed', { kind, id });
}

export function mapDataError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'conflict') throw fail('conflict', (error as Error).message ?? 'conflict');
  if (code === 'not_found') throw fail('not_found', (error as Error).message ?? 'not found');
  throw error;
}

export const MAX_DIMENSION_MM = 100_000;
const COUNTRY = /^[A-Z]{2}$/;
const CUSTOMS = /^[0-9]{6,10}$/;

export function countryOf(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!COUNTRY.test(text)) throw fail('bad_input', `${label} must be two letters`);
  return text;
}

export function customsOf(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value.replace(/[.\s]/g, '') : '';
  if (!CUSTOMS.test(text)) throw fail('bad_input', `${label} must be 6 to 10 digits`);
  return text;
}

export function dimensionOf(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  const mm = strictInt(value, label);
  if (mm > MAX_DIMENSION_MM) throw fail('bad_input', `${label} must be at most ${MAX_DIMENSION_MM}`);
  return mm;
}

/** Whole grams; length times width times height stays under 2**53 because each side is capped. */
export function volumetricGrams(
  length: number | null,
  width: number | null,
  height: number | null,
  divisor: number,
): number | null {
  if (length === null || width === null || height === null) return null;
  return Math.floor((length * width * height + divisor - 1) / divisor);
}
