export type EditorStatus =
  | 'clean'
  | 'dirty'
  | 'validating'
  | 'invalid'
  | 'saving'
  | 'conflict'
  | 'publishing'
  | 'published'
  | 'restoring';
export type Problem = { path: string; line: number; column: number; message: string };
export type EditorState = {
  status: EditorStatus;
  text: string;
  savedText: string;
  revision: number;
  problems: Problem[];
  server: { text: string; revision: number } | null;
  keepMineArmed: boolean;
  publishedVersion: number | null;
  readOnly: boolean;
};
export type EditorEvent =
  | { type: 'edit'; text: string }
  | { type: 'validate' }
  | { type: 'validated'; problems: Problem[] }
  | { type: 'save' }
  | { type: 'saved'; revision: number }
  | { type: 'save-conflict'; serverText: string; serverRevision: number }
  | { type: 'save-invalid'; problems: Problem[] }
  | { type: 'keep-mine' }
  | { type: 'use-theirs' }
  | { type: 'publish' }
  | { type: 'published'; version: number }
  | { type: 'restore' }
  | { type: 'restored'; text: string; revision: number }
  | { type: 'failed' };

export const initialEditor = (text: string, revision: number, readOnly: boolean): EditorState => ({
  status: 'clean',
  text,
  savedText: text,
  revision,
  problems: [],
  server: null,
  keepMineArmed: false,
  publishedVersion: null,
  readOnly,
});

/** Pure transitions. A read-only editor ignores every event that would change text or call a write route. */
export function reduce(state: EditorState, event: EditorEvent): EditorState {
  const writes = ['edit', 'save', 'publish', 'restore', 'keep-mine', 'use-theirs'];
  if (state.readOnly && writes.includes(event.type)) return state;
  switch (event.type) {
    case 'edit':
      if (['saving', 'publishing', 'restoring'].includes(state.status)) return state;
      return {
        ...state,
        text: event.text,
        status: event.text === state.savedText ? 'clean' : 'dirty',
        problems: [],
      };
    case 'validate':
      return { ...state, status: 'validating' };
    case 'validated':
      return {
        ...state,
        problems: event.problems,
        status: event.problems.length > 0 ? 'invalid' : state.text === state.savedText ? 'clean' : 'dirty',
      };
    case 'save':
      return state.status === 'dirty' || state.status === 'invalid' ? { ...state, status: 'saving' } : state;
    case 'saved':
      return {
        ...state,
        status: 'clean',
        savedText: state.text,
        revision: event.revision,
        problems: [],
        server: null,
        keepMineArmed: false,
      };
    case 'save-invalid':
      return { ...state, status: 'invalid', problems: event.problems };
    case 'save-conflict':
      return {
        ...state,
        status: 'conflict',
        server: { text: event.serverText, revision: event.serverRevision },
        keepMineArmed: false,
      };
    case 'keep-mine':
      if (state.status !== 'conflict' || state.server === null) return state;
      return state.keepMineArmed
        ? { ...state, status: 'dirty', revision: state.server.revision, server: null, keepMineArmed: false }
        : { ...state, keepMineArmed: true };
    case 'use-theirs':
      if (state.status !== 'conflict' || state.server === null) return state;
      return {
        ...state,
        status: 'clean',
        text: state.server.text,
        savedText: state.server.text,
        revision: state.server.revision,
        server: null,
        keepMineArmed: false,
        problems: [],
      };
    case 'publish':
      return state.status === 'clean' && state.problems.length === 0 ? { ...state, status: 'publishing' } : state;
    case 'published':
      return { ...state, status: 'published', publishedVersion: event.version };
    case 'restore':
      return state.status === 'clean' || state.status === 'published' || state.status === 'dirty'
        ? { ...state, status: 'restoring' }
        : state;
    case 'restored':
      return {
        ...state,
        status: 'clean',
        text: event.text,
        savedText: event.text,
        revision: event.revision,
        problems: [],
        publishedVersion: null,
      };
    case 'failed':
      return { ...state, status: state.text === state.savedText ? 'clean' : 'dirty' };
  }
}

/** Code-unit offset of the start of a 1-based line. Returns null past the last line. */
export function lineStart(text: string, line: number): number | null {
  if (!Number.isInteger(line) || line < 1) return null;
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset);
    if (next === -1) return null;
    offset = next + 1;
  }
  return offset;
}

/** Caret offset for a server problem. The server counts columns in code points; the textarea counts string code units. */
export function caretFor(text: string, line: number, column: number): number | null {
  const start = lineStart(text, line);
  if (start === null) return null;
  const lineEnd = text.indexOf('\n', start);
  const content = text.slice(start, lineEnd === -1 ? text.length : lineEnd);
  let units = 0;
  let points = 1;
  for (const ch of content) {
    if (points >= column) break;
    units += ch.length;
    points++;
  }
  return start + units;
}

/** The line and column the page announces on request. Column counts code points, as the server does. */
export function positionAt(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const line = before.split('\n').length;
  const lastBreak = before.lastIndexOf('\n');
  return { line, column: [...before.slice(lastBreak + 1)].length + 1 };
}

export const lineCount = (text: string): number => text.split('\n').length;

/** The gutter shows one number per line and is hidden from assistive technology. */
export const gutterNumbers = (text: string): number[] => Array.from({ length: lineCount(text) }, (_, i) => i + 1);

export function sizeProblem(text: string, limitBytes: number): { bytes: number; over: boolean } {
  const bytes = new TextEncoder().encode(text).length;
  return { bytes, over: bytes > limitBytes };
}

/** Format JSON through the platform parser. Invalid text is returned untouched with the parser's position hint. */
export function formatJson(text: string): { ok: true; text: string } | { ok: false } {
  try {
    return { ok: true, text: `${JSON.stringify(JSON.parse(text), null, 2)}\n` };
  } catch {
    return { ok: false };
  }
}

export type Version = {
  version: number;
  published_at: string;
  published_by: string;
  note: string | null;
  restored_from: number | null;
};
export const newestFirst = (versions: readonly Version[]): Version[] =>
  [...versions].sort((a, b) => b.version - a.version);

/** Plugin trees are never editable. Admin trees need the write permission. */
export function canEdit(source: 'admin' | 'plugin', permissions: ReadonlySet<string>): boolean {
  return source === 'admin' && permissions.has('screen:write');
}

export const problemLabel = (p: Problem): string => `${p.line}:${p.column}`;

/** Next problem for the "Next problem" button; wraps around. */
export function nextProblem(problems: readonly Problem[], current: number | null): number | null {
  if (problems.length === 0) return null;
  return current === null ? 0 : (current + 1) % problems.length;
}
