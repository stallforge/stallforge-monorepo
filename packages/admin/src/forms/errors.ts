// Server validation answers become messages on fields and one summary at the top. The server sends a JSON pointer, an Ajv
// keyword as the code, and params; the words come from the admin's own packs, plugin first, then core, then a generic line.
import { buildErrorSummary, type FieldError, type SummaryEntry } from '../kit/logic/error-summary.ts';
import type { LocalProblem } from './values.ts';

export type ServerError = { path: string; code: string; params?: Readonly<Record<string, unknown>>; message?: string };
export type Translate = {
  has: (key: string) => boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
};

/** Reads the error list from either place a route may put it. Entries of the wrong shape are dropped. */
export function errorsOf(body: unknown): ServerError[] {
  const o = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  const list = Array.isArray(o(body).errors) ? o(body).errors : o(o(o(body).error).details).errors;
  if (!Array.isArray(list)) return [];
  return list
    .map(o)
    .filter((e) => typeof e.path === 'string' && typeof e.code === 'string')
    .map(
      (e): ServerError => ({
        path: String(e.path),
        code: String(e.code),
        ...(typeof e.params === 'object' && e.params !== null ? { params: e.params as Record<string, unknown> } : {}),
        ...(typeof e.message === 'string' ? { message: e.message } : {}),
      }),
    );
}

/** "/items/3/name" to "items.3.name". A `required` error names the missing property in params, so it lands on that field. */
export function fieldOf(error: ServerError): string {
  const parts = error.path
    .split('/')
    .filter((p) => p !== '')
    .map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'));
  const missing = error.params?.missingProperty;
  if (error.code === 'required' && typeof missing === 'string') parts.push(missing);
  return parts.join('.');
}

const flat = (params: Readonly<Record<string, unknown>> | undefined): Record<string, string | number> =>
  Object.fromEntries(
    Object.entries(params ?? {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number') as [
      string,
      string | number,
    ][],
  );

export function messageFor(error: ServerError, field: string, owner: string, tr: Translate): string {
  const root = field.split('.')[0] ?? field;
  const keys = [
    `${owner}.settings.${root}.error.${error.code}`,
    `${owner}.settings.error.${error.code}`,
    `settings.error.${error.code}`,
  ];
  const hit = keys.find((k) => tr.has(k));
  return tr.t(hit ?? 'settings.error.invalid', flat(error.params)); // i18n-dynamic: settings.error.
}

export type MappedErrors = {
  /** Messages by field id; a list row error uses "items.3". */
  byField: Readonly<Record<string, readonly string[]>>;
  /** Errors for a key the form does not have, or a form-level error: shown in the summary, never silently dropped. */
  general: readonly string[];
  summary: readonly SummaryEntry[];
};

export function mapServerErrors(
  errors: readonly ServerError[],
  fieldLabels: Readonly<Record<string, string>>,
  owner: string,
  tr: Translate,
): MappedErrors {
  const list: FieldError[] = [];
  const general: string[] = [];
  const byField: Record<string, string[]> = {};
  for (const error of errors) {
    const field = fieldOf(error);
    const message = messageFor(error, field, owner, tr);
    const root = field.split('.')[0] ?? '';
    if (field === '' || !(root in fieldLabels)) {
      general.push(message);
      continue;
    }
    const bucket = byField[field] ?? [];
    bucket.push(message);
    byField[field] = bucket;
    list.push({ field, message });
  }
  const summary = buildErrorSummary(list, fieldLabels);
  return { byField, general, summary };
}

/** Problems found in the browser before sending (a number that is not a number, JSON that does not parse). */
export function mapLocalProblems(
  problems: readonly LocalProblem[],
  fieldLabels: Readonly<Record<string, string>>,
  tr: Translate,
): MappedErrors {
  const list: FieldError[] = problems.map((p) => {
    const localKey = `settings.local.${p.reason}`; // i18n-dynamic: settings.local.
    return {
      field: p.field,
      message: tr.t(localKey, p.line === undefined ? {} : { line: p.line, column: p.column ?? 1 }), // i18n-dynamic: settings.local.
    };
  });
  const byField: Record<string, string[]> = {};
  for (const e of list) {
    const bucket = byField[e.field] ?? [];
    bucket.push(e.message);
    byField[e.field] = bucket;
  }
  return { byField, general: [], summary: buildErrorSummary(list, fieldLabels) };
}
