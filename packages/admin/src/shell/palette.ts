import { brand } from '../brand/index.ts';
// Palette ranking and recents as pure functions. Nothing here reaches the network: the candidates come from the
// navigation answer the shell already holds, the recents from session storage and the actions from the shell.
import type { NavGroup } from './nav-model.ts';

export type Candidate = { id: string; kind: 'page' | 'action'; label: string; route?: string; hint?: string };
export type Result = Candidate & { recent: boolean };
export const MAX_RESULTS = 8;
export const MAX_RECENTS = 5;
export const RECENTS_KEY = `${brand.slug}.admin.recent-pages`;

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** Only entries the member can open and this admin has a page for. The server already withheld the rest. */
export function pageCandidates(groups: readonly NavGroup[], label: (titleKey: string) => string): Candidate[] {
  return groups.flatMap((g) =>
    g.items
      .filter((i) => i.available)
      .map((i): Candidate => ({ id: i.id, kind: 'page', label: label(i.title_key), route: i.route })),
  );
}

const WORD_BREAK = /[\s/>\-_.]+/;
function sameStart(collator: Intl.Collator, text: string, query: string): boolean {
  return text.length >= query.length && collator.compare(text.slice(0, query.length), query) === 0;
}
/** 0 exact prefix, 1 word prefix, 2 subsequence, null no match. */
export function score(collator: Intl.Collator, label: string, query: string): 0 | 1 | 2 | null {
  if (query === '') return 0;
  if (sameStart(collator, label, query)) return 0;
  if (label.split(WORD_BREAK).some((word) => word !== '' && sameStart(collator, word, query))) return 1;
  let at = 0;
  for (const wanted of query) {
    let found = false;
    while (at < label.length) {
      const have = label[at] ?? '';
      at += 1;
      if (collator.compare(have, wanted) === 0) {
        found = true;
        break;
      }
    }
    if (!found) return null;
  }
  return 2;
}

export type SearchInput = {
  query: string;
  candidates: readonly Candidate[];
  recents: readonly string[];
  locale?: string;
};
export function search({ query, candidates, recents, locale = 'en' }: SearchInput): Result[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', usage: 'search' });
  const sorter = new Intl.Collator(locale, { sensitivity: 'variant', numeric: true });
  const q = query.trim();
  const recency = (id: string) => {
    const at = recents.indexOf(id);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  if (q === '') {
    const recent = recents
      .map((id) => candidates.find((c) => c.id === id))
      .filter((c): c is Candidate => c !== undefined);
    const rest = candidates.filter((c) => !recents.includes(c.id));
    return [...recent.map((c) => ({ ...c, recent: true })), ...rest.map((c) => ({ ...c, recent: false }))].slice(
      0,
      MAX_RESULTS,
    );
  }
  return candidates
    .map((c) => ({ c, s: score(collator, c.label, q) }))
    .filter((x): x is { c: Candidate; s: 0 | 1 | 2 } => x.s !== null)
    .sort((a, b) => a.s - b.s || recency(a.c.id) - recency(b.c.id) || sorter.compare(a.c.label, b.c.label))
    .slice(0, MAX_RESULTS)
    .map(({ c }) => ({ ...c, recent: recents.includes(c.id) }));
}

export function createRecents(storage: StorageLike) {
  const read = (): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(RECENTS_KEY) ?? '[]');
      return Array.isArray(parsed)
        ? parsed.filter((v): v is string => typeof v === 'string').slice(0, MAX_RECENTS)
        : [];
    } catch {
      return [];
    }
  };
  return {
    list: read,
    push(id: string) {
      const next = [id, ...read().filter((x) => x !== id)].slice(0, MAX_RECENTS);
      try {
        storage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        /* storage may be full; recents are a convenience */
      }
      return next;
    },
  };
}

/** The wrap rule for arrow keys in the listbox. */
export const move = (index: number, delta: 1 | -1, length: number): number =>
  length === 0 ? -1 : (index + delta + length) % length;
