export type FieldError = { field: string; message: string };
export type SummaryEntry = { id: string; label: string; message: string; row?: number };

export const fieldDomId = (field: string) => `field-${field.replace(/[^A-Za-z0-9_-]/g, '-')}`;

export function buildErrorSummary(
  errors: readonly FieldError[],
  fieldLabels: Readonly<Record<string, string>>,
): SummaryEntry[] {
  const order = Object.keys(fieldLabels);
  const seen = new Set<string>();
  const rows: { entry: SummaryEntry; rank: number; at: number }[] = [];
  errors.forEach(({ field, message }, at) => {
    const [root = field, second] = field.split('.');
    const isRow = second !== undefined && /^\d+$/.test(second);
    const key = `${field}\u0000${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    const label = isRow ? root : field;
    const known = order.indexOf(label);
    rows.push({
      entry: {
        id: fieldDomId(field),
        label: fieldLabels[label] ?? label,
        message,
        ...(isRow ? { row: Number(second) + 1 } : {}),
      },
      rank: known === -1 ? Number.MAX_SAFE_INTEGER : known,
      at,
    });
  });
  return rows
    .sort((a, b) => a.rank - b.rank || (a.entry.row ?? 0) - (b.entry.row ?? 0) || a.at - b.at)
    .map(({ entry }) => entry);
}
