import type { Plain, PluginContext } from '#sdk';

export const PLUGIN_NAME = 'notification-templates';
export const CHANNEL = 'email';

export type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

export const EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,4}$/;
export const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
export const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function fail(
  code: 'bad_input' | 'not_found' | 'conflict' | 'unavailable' | 'not_configured',
  message: string,
  details?: Plain,
): Error {
  return Object.assign(new Error(message), { code, details });
}

export async function textSetting(ctx: PluginContext, key: string, fallback: string): Promise<string> {
  const value = await ctx.sdk.settings.get(key);
  return typeof value === 'string' ? value : fallback;
}

export async function numberSetting(ctx: PluginContext, key: string, fallback: number): Promise<number> {
  const value = await ctx.sdk.settings.get(key);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function mapDataError(error: unknown): never {
  const err = error as { code?: string; message?: string };
  if (err?.code === 'not_found') throw fail('not_found', err.message ?? 'row was not found');
  if (err?.code === 'conflict' || err?.code === 'version_conflict') {
    throw fail('conflict', err.message ?? 'row conflict');
  }
  if (err?.code === 'bad_input') throw fail('bad_input', err.message ?? 'invalid input');
  throw error;
}
