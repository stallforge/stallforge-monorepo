export const ADDRESS_MAX = 200;
const REGION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const COUNTRY = /^[A-Z]{2}$/; // VERIFY: the server accepts only country codes its country table lists; a refused code shows the generic line

// VERIFY: use the generated CustomerAddressInput type; this mirrors plugins/customers/src/address.ts.
export type AddressValue = {
  first_name: string;
  last_name: string;
  line1: string;
  city: string;
  postal_code: string;
  country: string;
  company?: string | null;
  line2?: string | null;
  region?: string | null;
  phone?: string | null;
  is_default?: boolean;
};
export type AddressField = keyof AddressValue;
export type FieldError = 'required' | 'too_long' | 'invalid';
export type AddressResult =
  | { ok: true; value: AddressValue }
  | { ok: false; errors: Partial<Record<AddressField, FieldError>> };

const REQUIRED = ['first_name', 'last_name', 'line1', 'city', 'postal_code', 'country'] as const;
const OPTIONAL = ['company', 'line2', 'region', 'phone'] as const;

function text(form: FormData, name: string): string {
  const raw = form.get(name);
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * mode 'create' drops empty optionals. mode 'update' sends null for an emptied optional so the visitor can clear it.
 * VERIFY: PATCH accepts null for an optional (the server's trimOptional does).
 */
export function addressFromForm(form: FormData, mode: 'create' | 'update' = 'create'): AddressResult {
  const errors: Partial<Record<AddressField, FieldError>> = {};
  const value: Record<string, string | boolean | null> = {};
  for (const name of REQUIRED) {
    const entry = text(form, name);
    if (entry === '') errors[name] = 'required';
    else if (entry.length > ADDRESS_MAX) errors[name] = 'too_long';
    else value[name] = entry;
  }
  for (const name of OPTIONAL) {
    const entry = text(form, name);
    if (entry === '') {
      if (mode === 'update') value[name] = null;
    } else if (entry.length > ADDRESS_MAX) errors[name] = 'too_long';
    else value[name] = entry;
  }
  if (typeof value.country === 'string') {
    value.country = value.country.toUpperCase();
    if (!COUNTRY.test(value.country)) errors.country = 'invalid';
  }
  if (typeof value.region === 'string') {
    value.region = value.region.toUpperCase();
    if (!REGION.test(value.region)) errors.region = 'invalid';
  }
  if (form.get('is_default') === 'on') value.is_default = true;
  else if (mode === 'update') value.is_default = false; // VERIFY: the server may refuse unsetting the only default
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: value as AddressValue };
}

/** The inverse for editing: string values for every field the form shows. Unknown keys on the address are never copied. */
export function addressToForm(address: Partial<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [...REQUIRED, ...OPTIONAL]) {
    const entry = address[name];
    out[name] = typeof entry === 'string' ? entry : '';
  }
  out.is_default = address.is_default === true ? 'on' : '';
  return out;
}
