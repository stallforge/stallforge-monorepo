export type MoneyReason =
  | 'empty'
  | 'not_a_number'
  | 'too_many_points'
  | 'too_many_decimals'
  | 'too_large'
  | 'unknown_currency';

export type MoneyResult = { ok: true; minor: number } | { ok: false; reason: MoneyReason };

const MAX_SAFE = String(Number.MAX_SAFE_INTEGER);

export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function parseMoney(text: string, currency: string): MoneyResult {
  let digits: number;
  try {
    digits = currencyDigits(currency);
  } catch {
    return { ok: false, reason: 'unknown_currency' };
  }
  const cleaned = text.trim().replaceAll(',', '');
  if (cleaned === '') return { ok: false, reason: 'empty' };
  if (cleaned.split('.').length > 2) return { ok: false, reason: 'too_many_points' };
  if (!/^\d*\.?\d*$/.test(cleaned) || cleaned === '.') return { ok: false, reason: 'not_a_number' };
  const [whole = '', fraction = ''] = cleaned.split('.');
  if (fraction.length > digits) return { ok: false, reason: 'too_many_decimals' };
  const minor = `${whole}${fraction.padEnd(digits, '0')}`.replace(/^0+(?=\d)/, '');
  if (minor.length > MAX_SAFE.length || (minor.length === MAX_SAFE.length && minor > MAX_SAFE)) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, minor: Number(minor) };
}

export function minorToDecimal(minor: number, digits: number): string {
  if (!Number.isSafeInteger(minor)) throw new RangeError('an amount in minor units must be a safe integer');
  const sign = minor < 0 ? '-' : '';
  const padded = String(Math.abs(minor)).padStart(digits + 1, '0');
  const whole = padded.slice(0, padded.length - digits);
  return digits === 0 ? `${sign}${whole}` : `${sign}${whole}.${padded.slice(padded.length - digits)}`;
}

export function formatMoney(
  minor: number,
  currency: string,
  { display = 'symbol' }: { display?: 'code' | 'symbol' } = {},
): string {
  const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency, currencyDisplay: display });
  return format.format(Number(minorToDecimal(minor, currencyDigits(currency))));
}
