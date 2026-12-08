export type Column = { id: string; priority: 1 | 2 | 3 };

/** Width in em from which a column of each priority shows. Priority 1 always shows. */
export const COLUMN_BREAKPOINTS = Object.freeze({ 1: 0, 2: 48, 3: 64 } as const);

export function visibleColumns<C extends Column>(
  columns: readonly C[],
  widthEm: number,
  forced: ReadonlySet<string> = new Set(),
): { shown: C[]; hidden: C[] } {
  const shown: C[] = [];
  const hidden: C[] = [];
  for (const column of columns) {
    const fits = column.priority === 1 || forced.has(column.id) || widthEm >= COLUMN_BREAKPOINTS[column.priority];
    (fits ? shown : hidden).push(column);
  }
  return { shown, hidden };
}
