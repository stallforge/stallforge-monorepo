import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog } from '../kit/index.ts';
import { type Candidate, type createRecents, move, search } from './palette.ts';
import { useT } from './use-t.ts';

export type PaletteViewProps = {
  open: boolean;
  candidates: readonly Candidate[];
  recents: ReturnType<typeof createRecents>;
  /** Runs a page entry (its route). Actions run through `onAction`. */
  onRun: (route: string) => void;
  onAction?: (id: string) => void;
  onClose: () => void;
};

/** A combobox dialog: input role combobox, list role listbox, the active option named by aria-activedescendant. */
export function PaletteView({ open, candidates, recents, onRun, onAction, onClose }: PaletteViewProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const results = useMemo(() => search({ query, candidates, recents: recents.list() }), [query, candidates, recents]);
  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      input.current?.focus();
    }
  }, [open]);
  // Reset the highlight when the query changes; the query is the intentional trigger.
  // biome-ignore lint/correctness/useExhaustiveDependencies: query is the intentional trigger
  useEffect(() => {
    setActive(0);
  }, [query]);
  const run = (index: number) => {
    const hit = results[index];
    if (hit === undefined) return;
    if (hit.kind === 'page' && hit.route !== undefined) onRun(hit.route);
    else onAction?.(hit.id);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('shell.palette_title')}
    >
      <input
        ref={input}
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={results[active] === undefined ? undefined : `${listId}-${active}`}
        aria-autocomplete="list"
        aria-label={t('shell.palette_label')}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((i) => move(i, 1, results.length));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => move(i, -1, results.length));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(active);
          }
        }}
      />
      <ul id={listId} aria-label={t('shell.palette_results')}>
        {results.map((r, i) => (
          <li key={r.id}>
            <button
              type="button"
              id={`${listId}-${i}`}
              className="ds-command-item"
              data-active={i === active ? 'true' : undefined}
              onMouseMove={() => setActive(i)}
              onClick={() => run(i)}
            >
              {r.label}
              {r.recent ? <span className="ds-sr-only"> {t('shell.palette_recent')}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      <p role="status" className="ds-sr-only">
        {results.length === 0 ? t('shell.palette_none') : t('shell.palette_count', { count: results.length })}
      </p>
    </Dialog>
  );
}
