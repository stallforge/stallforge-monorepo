import type { Plain, PluginContext } from '#sdk';

export type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

export const fail = (code: string, message: string, details?: Plain) =>
  Object.assign(new Error(message), { code, details });

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export const CHUNK_BYTES = 262_144;
export const MAX_BASE64 = Math.ceil(CHUNK_BYTES / 3) * 4;
export const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
// The loader mounts a plugin route at /plugins/<name><path>.
export const MOUNT = '/plugins/media';

export function idOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw fail('bad_input', `${label} is not valid`);
  }
  return value;
}

export function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} does not accept ${key}`);
  }
}

export const storage = (ctx: PluginContext, handler: string, input: Plain) =>
  ctx.sdk.slots.call({ slot: 'file-storage', handler, input });

export async function numberSetting(ctx: PluginContext, key: string, fallback: number, min: number, max: number) {
  const raw = await ctx.sdk.settings.get(key);
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback;
}

export async function allowedTypes(ctx: PluginContext): Promise<Set<string>> {
  const raw = await ctx.sdk.settings.get('allowed_types');
  const text = typeof raw === 'string' && raw.trim() !== '' ? raw : 'image/jpeg,image/png,image/webp,image/gif';
  const types = new Set(
    text
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== ''),
  );
  types.delete('image/svg+xml');
  return types;
}

export function base64url(raw: string): string {
  return raw.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
