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
