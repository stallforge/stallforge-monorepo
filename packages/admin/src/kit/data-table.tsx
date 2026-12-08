import type { ReactNode } from 'react';
import { type Column, visibleColumns } from './logic/table-columns.ts';
import { ScrollRegion } from './structure.tsx';

export type DataColumn<R> = Column & {
  header: string;
  cell: (row: R) => ReactNode;
  sortable?: boolean;
  align?: 'start' | 'end';
};

export type DataTableProps<R> = {
  caption: string;
  columns: readonly DataColumn<R>[];
  rows: readonly R[];
  rowId: (row: R) => string;
  sort?: { column: string; direction: 'ascending' | 'descending' };
  onSort?: (column: string) => void;
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (next: Set<string>) => void;
    rowLabel: (row: R) => string;
  };
  bulkBar?: ReactNode;
  resultsText: string;
  scrollLabel: string;
  widthEm: number;
};

export function DataTable<R>({
  caption,
  columns,
  rows,
  rowId,
  sort,
  onSort,
  selection,
  bulkBar,
  resultsText,
  scrollLabel,
  widthEm,
}: DataTableProps<R>) {
  const { shown } = visibleColumns(columns, widthEm);
  const allSelected = rows.length > 0 && rows.every((row) => selection?.selected.has(rowId(row)));
  return (
    <div className="ds-table-wrap">
      <div className="ds-table-live" aria-live="polite">
        {resultsText}
      </div>
      {bulkBar === undefined ? null : <div className="ds-table-bulk">{bulkBar}</div>}
      <ScrollRegion label={scrollLabel}>
        <table className="ds-table">
          <caption>{caption}</caption>
          <thead>
            <tr>
              {selection === undefined ? null : (
                <th scope="col">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    aria-label={caption}
                    onChange={(event) => {
                      const next = new Set(selection.selected);
                      if (event.currentTarget.checked) for (const row of rows) next.add(rowId(row));
                      else for (const row of rows) next.delete(rowId(row));
                      selection.onChange(next);
                    }}
                  />
                </th>
              )}
              {shown.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={sort?.column === column.id ? sort.direction : column.sortable ? 'none' : undefined}
                  className={column.align === 'end' ? 'ds-table-end' : undefined}
                >
                  {column.sortable ? (
                    <button type="button" className="ds-table-sort" onClick={() => onSort?.(column.id)}>
                      {column.header}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const id = rowId(row);
              return (
                <tr key={id}>
                  {selection === undefined ? null : (
                    <td>
                      <input
                        type="checkbox"
                        checked={selection.selected.has(id)}
                        aria-label={selection.rowLabel(row)}
                        onChange={(event) => {
                          const next = new Set(selection.selected);
                          if (event.currentTarget.checked) next.add(id);
                          else next.delete(id);
                          selection.onChange(next);
                        }}
                      />
                    </td>
                  )}
                  {shown.map((column) => (
                    <td key={column.id} className={column.align === 'end' ? 'ds-table-end' : undefined}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
    </div>
  );
}
