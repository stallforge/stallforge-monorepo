import type { Plain } from '#sdk';

type Fail = (code: string, message: string, details?: Record<string, Plain>) => Error;

const fail: Fail = (code, message, details) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

export type StoredAddress = {
  first_name: string;
  last_name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postal_code: string;
  country: string;
  phone: string | null;
  formatted: string;
};

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

/** Trim, lower-case and check one at-sign with length 3 to 254. */
export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'email must be a string');
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) {
    throw fail('bad_input', 'email must be between 3 and 254 characters');
  }
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) {
    throw fail('bad_input', 'email must contain exactly one at-sign with local and domain parts');
  }
  return email;
}

export function readStoredAddress(value: unknown): StoredAddress | null {
  if (value === null || value === undefined) return null;
  const row = asRecord(value);
  if (row === null) return null;
  const country = typeof row.country === 'string' ? row.country : '';
  const postal = typeof row.postal_code === 'string' ? row.postal_code : '';
  if (country === '' || postal === '') return null;
  return {
    first_name: String(row.first_name ?? ''),
    last_name: String(row.last_name ?? ''),
    company: row.company === null || row.company === undefined ? null : String(row.company),
    line1: String(row.line1 ?? ''),
    line2: row.line2 === null || row.line2 === undefined ? null : String(row.line2),
    city: String(row.city ?? ''),
    region: row.region === null || row.region === undefined || row.region === '' ? null : String(row.region),
    postal_code: postal,
    country,
    phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
    formatted: String(row.formatted ?? ''),
  };
}

/**
 * Choose the tax destination: shipping address when the cart needs shipping,
 * otherwise the billing address. Missing the required address is bad_input.
 */
export function taxDestination(
  requiresShipping: boolean,
  shippingAddress: StoredAddress | null,
  billingAddress: StoredAddress | null,
): Plain {
  const chosen = requiresShipping ? shippingAddress : billingAddress;
  const label = requiresShipping ? 'shipping_address' : 'billing_address';
  if (chosen === null) {
    throw fail('bad_input', `${label} is required`, { field: label });
  }
  const shipTo: Plain = { country: chosen.country, postal_code: chosen.postal_code };
  if (chosen.region !== null) shipTo.region = chosen.region;
  return shipTo;
}

export function destinationFromAddress(address: StoredAddress): Plain {
  const destination: Plain = { country: address.country, postal_code: address.postal_code };
  if (address.region !== null) destination.region = address.region;
  return destination;
}
