import { countryName } from './countries.ts';

export type AddressInput = {
  first_name: string;
  last_name: string;
  company?: string | null;
  line1: string;
  line2?: string | null;
  city: string;
  region?: string | null;
  postal_code: string;
  country: string;
  phone?: string | null;
};

export type NormalizedAddress = {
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
};

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

const MAX_LEN = 200;
const REGION_RE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

function trimOptional(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > MAX_LEN) throw fail('bad_input', `${label} must be at most ${MAX_LEN} characters`);
  return trimmed;
}

function trimRequired(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${label} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_LEN) throw fail('bad_input', `${label} must be at most ${MAX_LEN} characters`);
  return trimmed;
}

export function normalizeAddress(input: AddressInput | Record<string, unknown>): NormalizedAddress {
  const country = trimRequired(input.country, 'country').toUpperCase();
  let region = trimOptional(input.region, 'region');
  if (region !== null) region = region.toUpperCase();
  return {
    first_name: trimRequired(input.first_name, 'first_name'),
    last_name: trimRequired(input.last_name, 'last_name'),
    company: trimOptional(input.company, 'company'),
    line1: trimRequired(input.line1, 'line1'),
    line2: trimOptional(input.line2, 'line2'),
    city: trimRequired(input.city, 'city'),
    region,
    postal_code: trimRequired(input.postal_code, 'postal_code'),
    country,
    phone: trimOptional(input.phone, 'phone'),
  };
}

export function validateAddress(input: AddressInput | Record<string, unknown>): {
  address: NormalizedAddress;
  formatted: string;
} {
  const address = normalizeAddress(input);
  if (countryName(address.country) === undefined) {
    throw fail('bad_input', `country ${address.country} is not a known ISO 3166-1 alpha-2 code`);
  }
  if (address.region !== null) {
    if (!REGION_RE.test(address.region)) {
      throw fail('bad_input', 'region must be an ISO 3166-2 code of the form CC- plus 1 to 3 letters or digits');
    }
    if (!address.region.startsWith(`${address.country}-`)) {
      throw fail('bad_input', 'region country prefix must match the address country');
    }
  }
  return { address, formatted: formatAddress(address) };
}

export function formatAddress(address: NormalizedAddress): string {
  const lines: string[] = [`${address.first_name} ${address.last_name}`];
  if (address.company) lines.push(address.company);
  lines.push(address.line1);
  if (address.line2) lines.push(address.line2);
  const locality = [address.city, address.region, address.postal_code].filter(Boolean).join(' ');
  lines.push(locality);
  lines.push(countryName(address.country) ?? address.country);
  return lines.join('\n');
}
