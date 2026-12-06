// Shared types and small helpers for the checkout attempt, the payment undo and the provider events consumer.
import type { Plain } from '#sdk';
import type { OrdersSdk, Row } from './transitions.ts';

/** The orders SDK plus the once-only inbound events area the events consumer uses. */
export type CheckoutSdk = OrdersSdk & {
  inbound: { once(input: { event_id: string }): Promise<{ first: boolean }> };
};

export type AttemptState = 'started' | 'session_open' | 'authorized' | 'placed' | 'failed' | 'abandoned';
export type CompleteSource = 'browser' | 'webhook' | 'reconcile';

export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'internal_error';
}

/** True when another caller changed the row first: read it again and decide again. */
export function isRace(error: unknown): boolean {
  const code = codeOf(error);
  if (code === 'version_conflict' || code === 'precondition_failed') return true;
  if (code !== 'conflict') return false;
  const details = (error as { details?: Record<string, unknown> | null }).details ?? null;
  return details !== null && (details.reason === 'stale_version' || 'key' in details);
}

export function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

export function record(value: unknown, label: string): Record<string, Plain> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error(`${label} did not answer an object`), { code: 'internal_error' });
  }
  return value as Record<string, Plain>;
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
