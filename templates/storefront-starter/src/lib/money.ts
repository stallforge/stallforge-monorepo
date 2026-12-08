export function formatMinor(amount: string, currency: string): string {
  const negative = amount.startsWith('-');
  const digitsOnly = negative ? amount.slice(1) : amount;
  if (!/^(0|[1-9][0-9]{0,18})$/.test(digitsOnly)) throw new Error('amount must be a digit string of minor units');
  const digits =
    new Intl.NumberFormat('en-IN', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const padded = digitsOnly.padStart(digits + 1, '0');
  const major = BigInt(padded.slice(0, padded.length - digits));
  const minor = digits === 0 ? '' : `.${padded.slice(padded.length - digits)}`;
  const body = `${currency} ${new Intl.NumberFormat('en-IN').format(major)}${minor}`;
  return negative ? `-${body}` : body;
}

// Display amounts to minor units by string math only. No floating point anywhere in this file.
export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

const PLAIN_DECIMAL = /^([0-9]{1,15})(?:\.([0-9]{1,12}))?$/;

/** '12.5' in INR becomes '1250'. Returns null for anything that is not a plain non-negative decimal that fits the currency. */
export function toMinor(input: string, currency: string): string | null {
  const match = PLAIN_DECIMAL.exec(input.trim());
  if (match === null) return null;
  const digits = currencyDigits(currency);
  const whole = match[1];
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return null;
  // Strip leading zeros but keep one digit, so the result matches the server's digit-string pattern.
  return `${whole}${fraction.padEnd(digits, '0')}`.replace(/^0+(?=[0-9])/, '');
}
