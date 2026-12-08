import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { type Held, type MatrixResource, matrixState, nextCell, toggleCell, toggleRow } from './logic/matrix.ts';

export type RoleMatrixProps = {
  caption: string;
  resources: readonly (MatrixResource & { label: string; group: string })[];
  operations: readonly string[];
  held: Held;
  onChange: (next: Set<string>) => void;
  readOnly?: boolean;
  rtl?: boolean;
  labels: {
    allColumn: string;
    absentCell: string;
    rowToggle: (resource: string) => string;
    cell: (resource: string, operation: string) => string;
  };
};

export function RoleMatrix({
  caption,
  resources,
  operations,
  held,
  onChange,
  readOnly = false,
  rtl = false,
  labels,
}: RoleMatrixProps) {
  const [pos, setPos] = useState({ row: 0, col: 0 });
  const [narrow, setNarrow] = useState(false);
  const cells = useRef(new Map<string, HTMLInputElement>());
  const state = matrixState(resources, held);
  const focusable = resources.map((r) => [true, ...operations.map((op) => r.operations.includes(op))]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 40em)');
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === ' ') return;
    const target = nextCell(focusable, pos, event.key, { ctrl: event.ctrlKey || event.metaKey, rtl });
    if (target.row !== pos.row || target.col !== pos.col) {
      event.preventDefault();
      setPos(target);
      cells.current.get(`${target.row}:${target.col}`)?.focus();
    }
  }

  if (narrow) {
    return (
      <div className="ds-matrix-narrow">
        <p className="ds-matrix-caption">{caption}</p>
        {resources.map((resource) => (
          <fieldset key={resource.id} className="ds-matrix-fieldset" disabled={readOnly}>
            <legend>{resource.label}</legend>
            <label className="ds-check">
              <input
                type="checkbox"
                checked={state[resource.id]?.row === 'all'}
                ref={(node) => {
                  if (node) node.indeterminate = state[resource.id]?.row === 'some';
                }}
                onChange={() => onChange(toggleRow(resource, held))}
              />
              <span>{labels.rowToggle(resource.label)}</span>
            </label>
            {operations.map((operation) => {
              const cell = state[resource.id]?.cells[operation];
              if (cell === undefined || cell === 'absent') {
                return (
                  <p key={operation} className="ds-matrix-absent">
                    {labels.absentCell}
                  </p>
                );
              }
              return (
                <label key={operation} className="ds-check">
                  <input
                    type="checkbox"
                    checked={cell === 'on'}
                    onChange={() => onChange(toggleCell(resource, held, operation))}
                  />
                  <span>{labels.cell(resource.label, operation)}</span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
    );
  }

  return (
    <div
      role="grid"
      className="ds-matrix"
      aria-readonly={readOnly || undefined}
      aria-label={caption}
      onKeyDown={onKeyDown}
    >
      <div role="row" className="ds-matrix-row ds-matrix-head">
        <div role="columnheader">{caption}</div>
        <div role="columnheader">{labels.allColumn}</div>
        {operations.map((operation) => (
          <div key={operation} role="columnheader">
            {operation}
          </div>
        ))}
      </div>
      {resources.map((resource, rowIndex) => {
        const row = state[resource.id]?.row ?? 'none';
        return (
          <div key={resource.id} role="row" className="ds-matrix-row">
            <div role="rowheader">{resource.label}</div>
            <div role="gridcell">
              <input
                type="checkbox"
                tabIndex={pos.row === rowIndex && pos.col === 0 ? 0 : -1}
                ref={(node) => {
                  if (node) {
                    cells.current.set(`${rowIndex}:0`, node);
                    node.indeterminate = row === 'some';
                  }
                }}
                checked={row === 'all'}
                disabled={readOnly}
                aria-label={labels.rowToggle(resource.label)}
                onFocus={() => setPos({ row: rowIndex, col: 0 })}
                onChange={() => {
                  if (!readOnly) onChange(toggleRow(resource, held));
                }}
              />
            </div>
            {operations.map((operation, opIndex) => {
              const col = opIndex + 1;
              const cell = state[resource.id]?.cells[operation];
              if (cell === undefined || cell === 'absent') {
                return (
                  <div key={operation} role="gridcell" aria-hidden="true">
                    {labels.absentCell}
                  </div>
                );
              }
              return (
                <div key={operation} role="gridcell">
                  <input
                    type="checkbox"
                    tabIndex={pos.row === rowIndex && pos.col === col ? 0 : -1}
                    ref={(node) => {
                      if (node) cells.current.set(`${rowIndex}:${col}`, node);
                    }}
                    checked={cell === 'on'}
                    disabled={readOnly}
                    aria-label={labels.cell(resource.label, operation)}
                    onFocus={() => setPos({ row: rowIndex, col })}
                    onChange={() => {
                      if (!readOnly) onChange(toggleCell(resource, held, operation));
                    }}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
