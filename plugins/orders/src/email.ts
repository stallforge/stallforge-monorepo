import type { OrdersSdk } from './transitions.ts';

export const normalizeEmail = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/** Lowercase hex SHA-256 of the normalized email, or '' when there is no address. */
export async function emailHashOf(sdk: Pick<OrdersSdk, 'crypto'>, normalized: string): Promise<string> {
  return normalized === '' ? '' : sdk.crypto.sha256({ data_text: normalized });
}
