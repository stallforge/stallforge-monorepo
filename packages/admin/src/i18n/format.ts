const DEFAULT_LOCALE = 'en-IN';

function currencyDigits(currency: string): number {
  return (
    new Intl.NumberFormat(DEFAULT_LOCALE, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** Shift an integer minor-unit amount to a decimal string without floating point. */
export function minorToDecimalString(minor: number | string, digits: number): string {
  let text = typeof minor === 'number' ? String(Math.trunc(minor)) : String(minor).trim();
  if (typeof minor === 'number' && !Number.isFinite(minor)) {
    throw new RangeError('minor units must be finite');
  }
  if (!/^-?\d+$/.test(text)) throw new RangeError('minor units must be an integer or digit string');
  const negative = text.startsWith('-');
  if (negative) text = text.slice(1);
  text = text.replace(/^0+(?=\d)/, '') || '0';
  if (digits === 0) return negative ? `-${text}` : text;
  const padded = text.padStart(digits + 1, '0');
  const whole = padded.slice(0, padded.length - digits).replace(/^0+(?=\d)/, '') || '0';
  const frac = padded.slice(padded.length - digits);
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

function exceedsSafeInteger(minor: number | string): boolean {
  if (typeof minor === 'number') return !Number.isSafeInteger(minor);
  const digitsOnly = minor.trim().replace(/^-/, '');
  if (!/^\d+$/.test(digitsOnly)) return true;
  const max = String(Number.MAX_SAFE_INTEGER);
  return digitsOnly.length > max.length || (digitsOnly.length === max.length && digitsOnly > max);
}

function groupWhole(whole: string, locale: string): string {
  if (whole.length <= 3) return whole;
  const indian = locale.toLowerCase().includes('in');
  const parts: string[] = [];
  let rest = whole;
  parts.unshift(rest.slice(-3));
  rest = rest.slice(0, -3);
  const size = indian ? 2 : 3;
  while (rest.length > size) {
    parts.unshift(rest.slice(-size));
    rest = rest.slice(0, -size);
  }
  if (rest) parts.unshift(rest);
  const sep = new Intl.NumberFormat(locale).formatToParts(1000).find((part) => part.type === 'group')?.value ?? ',';
  return parts.join(sep);
}

export function formatMoney(minor: number | string, currency: string, locale = DEFAULT_LOCALE): string {
  const digits = currencyDigits(currency);
  const decimal = minorToDecimalString(minor, digits);
  if (!exceedsSafeInteger(minor)) {
    const asNumber = Number(decimal);
    if (Number.isFinite(asNumber)) {
      return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(asNumber);
    }
  }
  const negative = decimal.startsWith('-');
  const abs = negative ? decimal.slice(1) : decimal;
  const [whole = '0', frac = ''] = abs.split('.');
  const amount = frac !== '' ? `${groupWhole(whole, locale)}.${frac}` : groupWhole(whole, locale);
  const sample = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).formatToParts(0);
  let out = '';
  for (const part of sample) {
    if (part.type === 'integer' || part.type === 'group' || part.type === 'decimal' || part.type === 'fraction') {
      if (part.type === 'integer') {
        out += amount;
        // skip remaining numeric parts from the zero sample
        continue;
      }
      if (part.type === 'group' || part.type === 'decimal' || part.type === 'fraction') continue;
    } else {
      out += part.value;
    }
  }
  // If the sample had no integer part somehow, fall back to prefixing the symbol.
  if (!out.includes(amount)) {
    const symbol = sample.find((part) => part.type === 'currency')?.value ?? currency;
    out = `${symbol}${amount}`;
  }
  return negative ? `-${out.replace(/^-/, '')}` : out;
}

export function formatNumber(value: number, locale = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** Format a byte count with a binary unit (B, KB, MB, GB) using the shared number formatter. */
export function formatBytes(bytes: number, locale = DEFAULT_LOCALE): string {
  if (!Number.isFinite(bytes) || bytes < 0) return `${formatNumber(0, locale)} B`;
  const units = ['B', 'KB', 'MB', 'GB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${formatNumber(shown, locale)} ${units[unit]}`;
}

export function formatDate(
  value: Date | string | number,
  kind: 'date' | 'datetime' | 'time' = 'date',
  { locale = DEFAULT_LOCALE, timeZone }: { locale?: string; timeZone?: string } = {},
): string {
  const date = value instanceof Date ? value : new Date(value);
  const options: Intl.DateTimeFormatOptions =
    kind === 'date'
      ? { dateStyle: 'medium' }
      : kind === 'time'
        ? { timeStyle: 'short' }
        : { dateStyle: 'medium', timeStyle: 'short' };
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat(locale, options).format(date);
}

const RELATIVE_DIVISIONS: { amount: number; unit: Intl.RelativeTimeFormatUnit }[] = [
  { amount: 60, unit: 'second' },
  { amount: 60, unit: 'minute' },
  { amount: 24, unit: 'hour' },
  { amount: 7, unit: 'day' },
  { amount: 4.34524, unit: 'week' },
  { amount: 12, unit: 'month' },
  { amount: Number.POSITIVE_INFINITY, unit: 'year' },
];

export function formatRelative(
  value: Date | string | number,
  now: Date | string | number = new Date(),
  locale = DEFAULT_LOCALE,
): string {
  const then = value instanceof Date ? value : new Date(value);
  const base = now instanceof Date ? now : new Date(now);
  let duration = (then.getTime() - base.getTime()) / 1000;
  for (const division of RELATIVE_DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(Math.round(duration), division.unit);
    }
    duration /= division.amount;
  }
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(Math.round(duration), 'year');
}

export function formatList(items: string[], locale = DEFAULT_LOCALE): string {
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);
}

export function compareText(a: string, b: string, locale = DEFAULT_LOCALE): number {
  return new Intl.Collator(locale).compare(a, b);
}
