export type MatrixResource = { id: string; operations: readonly string[] };
export type CellState = 'on' | 'off' | 'absent';
export type RowState = 'none' | 'some' | 'all';
export type Held = ReadonlySet<string>;

export const policyName = (resource: string, operation: string) => `${resource}:${operation}`;

export function cellState(resource: MatrixResource, held: Held, operation: string): CellState {
  if (!resource.operations.includes(operation)) return 'absent';
  return held.has(policyName(resource.id, '*')) || held.has(policyName(resource.id, operation)) ? 'on' : 'off';
}

export function rowState(resource: MatrixResource, held: Held): RowState {
  if (held.has(policyName(resource.id, '*'))) return 'all';
  const on = resource.operations.filter((op) => cellState(resource, held, op) === 'on').length;
  return on === 0 ? 'none' : on === resource.operations.length ? 'all' : 'some';
}

export function matrixState(resources: readonly MatrixResource[], held: Held) {
  return Object.fromEntries(
    resources.map((resource) => [
      resource.id,
      {
        row: rowState(resource, held),
        cells: Object.fromEntries(resource.operations.map((op) => [op, cellState(resource, held, op)])),
      },
    ]),
  );
}

export function toggleCell(resource: MatrixResource, held: Held, operation: string): Set<string> {
  const next = new Set(held);
  const state = cellState(resource, held, operation);
  if (state === 'absent') return next;
  if (state === 'off') {
    next.add(policyName(resource.id, operation));
  } else if (next.delete(policyName(resource.id, '*'))) {
    for (const op of resource.operations) if (op !== operation) next.add(policyName(resource.id, op));
  } else {
    next.delete(policyName(resource.id, operation));
  }
  return next;
}

export function toggleRow(resource: MatrixResource, held: Held): Set<string> {
  const next = new Set(held);
  for (const op of resource.operations) next.delete(policyName(resource.id, op));
  next.delete(policyName(resource.id, '*'));
  if (rowState(resource, held) !== 'all') next.add(policyName(resource.id, '*'));
  return next;
}

export type Pos = { row: number; col: number };

export function nextCell(
  focusable: readonly (readonly boolean[])[],
  from: Pos,
  key: string,
  { ctrl = false, rtl = false }: { ctrl?: boolean; rtl?: boolean } = {},
): Pos {
  const rows = focusable.length;
  const cols = focusable[0]?.length ?? 0;
  const can = (row: number, col: number) => focusable[row]?.[col] === true;
  const walk = (dr: number, dc: number): Pos => {
    for (
      let row = from.row + dr, col = from.col + dc;
      row >= 0 && row < rows && col >= 0 && col < cols;
      row += dr, col += dc
    ) {
      if (can(row, col)) return { row, col };
    }
    return from;
  };
  const edge = (row: number, last: boolean): Pos => {
    const order = Array.from({ length: cols }, (_, i) => (last ? cols - 1 - i : i));
    return { row, col: order.find((col) => can(row, col)) ?? from.col };
  };
  switch (key) {
    case 'ArrowRight':
      return walk(0, rtl ? -1 : 1);
    case 'ArrowLeft':
      return walk(0, rtl ? 1 : -1);
    case 'ArrowDown':
      return walk(1, 0);
    case 'ArrowUp':
      return walk(-1, 0);
    case 'Home':
      return edge(ctrl ? 0 : from.row, false);
    case 'End':
      return edge(ctrl ? rows - 1 : from.row, true);
    default:
      return from;
  }
}

export type MatrixSummary = {
  resource: string;
  view: boolean;
  edit: boolean;
  extras: string[];
};

export function summarize(resource: MatrixResource, held: Held): MatrixSummary {
  const view = cellState(resource, held, 'read') === 'on';
  const edit = cellState(resource, held, 'write') === 'on' || cellState(resource, held, 'update') === 'on';
  const extras = resource.operations.filter(
    (op) => op !== 'read' && op !== 'write' && op !== 'update' && cellState(resource, held, op) === 'on',
  );
  return { resource: resource.id, view, edit, extras };
}
