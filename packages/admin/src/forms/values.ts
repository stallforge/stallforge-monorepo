// Editable state of one form, and the conversion between what a person types and what the server stores. The state holds
// text for text-like fields, so a half-typed number is never lost; typed values exist only at the moment of saving.
import { currencyDigits, minorToDecimal, parseMoney } from '../kit/logic/money.ts';
import type { FormDescription, FormField } from './model.ts';

export type Raw = string | boolean | readonly string[];
export type SecretEdit = { mode: 'unchanged' } | { mode: 'replace'; text: string } | { mode: 'clear' };
export type FormState = { raw: Readonly<Record<string, Raw>>; secrets: Readonly<Record<string, SecretEdit>> };

export const MAX_JSON_BYTES = 65536;

export type ParseProblem =
  | 'not_a_number'
  | 'not_an_integer'
  | 'not_safe_integer'
  | 'not_an_option'
  | 'not_a_duration'
  | 'json_invalid'
  | 'json_too_large'
  | 'money_invalid'
  | 'list_item_invalid';
export type Parsed = { ok: true; value: unknown } | { ok: false; reason: ParseProblem; line?: number; column?: number };

// ---- JSON text -------------------------------------------------------------------------------------------------------
export type JsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'json_invalid' | 'json_too_large'; line?: number; column?: number };

/**
 * Where JSON text stops being valid, as an offset, or null when it is valid. Engines word their errors differently and often name
 * no position, so the position comes from this small scanner and the message is never read. It runs only after `JSON.parse` failed.
 */
export function jsonErrorOffset(s: string): number | null {
  let i = 0;
  const fail = (): never => {
    throw i;
  };
  const ws = () => {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r')) i += 1;
  };
  const lit = (word: string) => {
    for (const ch of word) {
      if (s[i] !== ch) fail();
      i += 1;
    }
  };
  const digits = (): number => {
    const at = i;
    while (i < s.length) {
      const ch = s[i] ?? '';
      if (ch < '0' || ch > '9') break;
      i += 1;
    }
    return i - at;
  };
  const str = () => {
    i += 1;
    while (i < s.length) {
      const c = s[i] ?? '';
      if (c === '"') {
        i += 1;
        return;
      }
      if (c < ' ') fail();
      if (c === '\\') {
        i += 1;
        const e = s[i];
        if (e === 'u') {
          for (let k = 1; k <= 4; k += 1) {
            if (!/[0-9a-fA-F]/.test(s[i + k] ?? '')) {
              i += k;
              fail();
            }
          }
          i += 5;
          continue;
        }
        if (e === undefined || !'"\\/bfnrt'.includes(e)) fail();
      }
      i += 1;
    }
    fail();
  };
  const num = () => {
    if (s[i] === '-') i += 1;
    if (s[i] === '0') i += 1;
    else if (digits() === 0) fail();
    if (s[i] === '.') {
      i += 1;
      if (digits() === 0) fail();
    }
    if (s[i] === 'e' || s[i] === 'E') {
      i += 1;
      if (s[i] === '+' || s[i] === '-') i += 1;
      if (digits() === 0) fail();
    }
  };
  const value = (depth: number): void => {
    if (depth > 512) fail();
    ws();
    const c = s[i];
    if (c === '{') {
      i += 1;
      ws();
      if (s[i] === '}') {
        i += 1;
        return;
      }
      for (;;) {
        ws();
        if (s[i] !== '"') fail();
        str();
        ws();
        if (s[i] !== ':') fail();
        i += 1;
        value(depth + 1);
        ws();
        if (s[i] === ',') {
          i += 1;
          continue;
        }
        if (s[i] === '}') {
          i += 1;
          return;
        }
        fail();
      }
    } else if (c === '[') {
      i += 1;
      ws();
      if (s[i] === ']') {
        i += 1;
        return;
      }
      for (;;) {
        value(depth + 1);
        ws();
        if (s[i] === ',') {
          i += 1;
          continue;
        }
        if (s[i] === ']') {
          i += 1;
          return;
        }
        fail();
      }
    } else if (c === '"') str();
    else if (c === 't') lit('true');
    else if (c === 'f') lit('false');
    else if (c === 'n') lit('null');
    else if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) num();
    else fail();
  };
  try {
    value(0);
    ws();
    return i < s.length ? i : null;
  } catch (offset) {
    if (typeof offset === 'number') return offset;
    throw offset;
  }
}

/** Line and column (both from one) of an offset. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length, column: (before.at(-1) ?? '').length + 1 };
}

export function parseJson(text: string): JsonResult {
  if (new TextEncoder().encode(text).length > MAX_JSON_BYTES) return { ok: false, reason: 'json_too_large' };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    const offset = jsonErrorOffset(text);
    return offset === null
      ? { ok: false, reason: 'json_invalid' }
      : { ok: false, reason: 'json_invalid', ...lineColumn(text, offset) };
  }
}
export function formatJson(text: string): { ok: true; text: string } | { ok: false; line?: number; column?: number } {
  const parsed = parseJson(text);
  return parsed.ok
    ? { ok: true, text: JSON.stringify(parsed.value, null, 2) }
    : { ok: false, ...(parsed.line === undefined ? {} : { line: parsed.line, column: parsed.column }) };
}

// ---- one field -------------------------------------------------------------------------------------------------------
const DURATION_UNITS: Readonly<Record<string, string>> = {
  s: 'S',
  sec: 'S',
  second: 'S',
  seconds: 'S',
  m: 'M',
  min: 'M',
  minute: 'M',
  minutes: 'M',
  h: 'H',
  hour: 'H',
  hours: 'H',
  d: 'D',
  day: 'D',
  days: 'D',
};
/** "PT90S" stays as it is; "90 seconds" and "2h" become ISO-8601. Anything else is not a duration. */
export function parseDuration(text: string): string | null {
  const t = text.trim();
  if (/^P(?!$)(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/i.test(t)) return t.toUpperCase();
  const m = /^(\d+)\s*([a-z]+)$/i.exec(t);
  const unit = m === null ? undefined : DURATION_UNITS[m[2]?.toLowerCase() ?? ''];
  if (m === null || unit === undefined) return null;
  return unit === 'D' ? `P${m[1]}D` : `PT${m[1]}${unit}`;
}

export function parseField(field: FormField, raw: Raw): Parsed {
  switch (field.kind) {
    case 'boolean':
      return { ok: true, value: raw === true };
    case 'list': {
      const items = Array.isArray(raw) ? (raw as readonly string[]) : [];
      const itemKind = field.constraints.itemKind;
      const out: unknown[] = [];
      for (const item of items) {
        if (itemKind === 'integer' || itemKind === 'number') {
          const n = parseNumber(item.trim(), itemKind === 'integer');
          if (!n.ok) return { ok: false, reason: 'list_item_invalid' };
          out.push(n.value);
        } else out.push(item);
      }
      return { ok: true, value: out };
    }
    case 'enum': {
      const text = String(raw);
      if (text === '') return { ok: true, value: '' };
      return field.options?.some((o) => o.value === text) === false
        ? { ok: false, reason: 'not_an_option' }
        : { ok: true, value: text };
    }
    case 'integer':
    case 'number': {
      const text = String(raw).trim();
      return text === '' ? { ok: true, value: null } : parseNumber(text, field.kind === 'integer');
    }
    case 'money': {
      const text = String(raw).trim();
      if (text === '') return { ok: true, value: null };
      const currency = typeof field.constraints.currency === 'string' ? field.constraints.currency : 'INR';
      const parsed = parseMoney(text, currency);
      return parsed.ok ? { ok: true, value: parsed.minor } : { ok: false, reason: 'money_invalid' };
    }
    case 'duration': {
      const text = String(raw).trim();
      if (text === '') return { ok: true, value: '' };
      const iso = parseDuration(text);
      return iso === null ? { ok: false, reason: 'not_a_duration' } : { ok: true, value: iso };
    }
    case 'json': {
      const text = String(raw);
      if (text.trim() === '') return { ok: true, value: null };
      const parsed = parseJson(text);
      return parsed.ok
        ? { ok: true, value: parsed.value }
        : {
            ok: false,
            reason: parsed.reason,
            ...(parsed.line === undefined ? {} : { line: parsed.line, column: parsed.column }),
          };
    }
    default:
      return { ok: true, value: String(raw) }; // string, text, url and secret text go through unchanged
  }
}

/** Decimal and integer text to a number with no floating point surprise: an integer outside the safe range is refused, never rounded. */
function parseNumber(text: string, integerOnly: boolean): Parsed {
  if (integerOnly) {
    if (!/^-?\d+$/.test(text)) return { ok: false, reason: 'not_an_integer' };
    const big = BigInt(text);
    if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER))
      return { ok: false, reason: 'not_safe_integer' };
    return { ok: true, value: Number(big) };
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return { ok: false, reason: 'not_a_number' };
  const n = Number(text);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: 'not_a_number' };
}

// ---- state -----------------------------------------------------------------------------------------------------------
export function toRaw(field: FormField, value: unknown): Raw {
  switch (field.kind) {
    case 'boolean':
      return value === true;
    case 'list':
      return Array.isArray(value) ? value.map(String) : [];
    case 'json':
      return value === undefined || value === null ? '' : JSON.stringify(value, null, 2);
    case 'money': {
      if (typeof value !== 'number') return '';
      const currency = typeof field.constraints.currency === 'string' ? field.constraints.currency : 'INR';
      return minorToDecimal(value, currencyDigits(currency));
    }
    case 'secret':
      return '';
    default:
      return value === undefined || value === null ? '' : String(value);
  }
}

export function initialState(desc: FormDescription): FormState {
  const raw: Record<string, Raw> = {};
  const secrets: Record<string, SecretEdit> = {};
  for (const field of desc.fields) {
    if (field.kind === 'secret') secrets[field.id] = { mode: 'unchanged' };
    else raw[field.id] = toRaw(field, field.id in desc.values ? desc.values[field.id] : field.default);
  }
  return { raw, secrets };
}

const sameRaw = (a: Raw | undefined, b: Raw | undefined) => JSON.stringify(a) === JSON.stringify(b);

export function setRaw(state: FormState, id: string, value: Raw): FormState {
  return { ...state, raw: { ...state.raw, [id]: value } };
}
export function setSecret(state: FormState, id: string, edit: SecretEdit): FormState {
  return { ...state, secrets: { ...state.secrets, [id]: edit } };
}

/** A secret counts as changed only when a value was typed or the member chose Clear; an empty Replace box changes nothing. */
const secretChanged = (e: SecretEdit | undefined) =>
  e !== undefined && (e.mode === 'clear' || (e.mode === 'replace' && e.text !== ''));

export function dirtyIds(desc: FormDescription, state: FormState): string[] {
  const base = initialState(desc);
  return desc.fields
    .filter((f) =>
      f.kind === 'secret' ? secretChanged(state.secrets[f.id]) : !sameRaw(state.raw[f.id], base.raw[f.id]),
    )
    .map((f) => f.id);
}

/** The values a visibility rule reads: parsed where the text parses, the raw text otherwise, so a rule never throws on half-typed input. */
export function valuesForRules(desc: FormDescription, state: FormState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of desc.fields) {
    if (field.kind === 'secret') {
      out[field.id] = desc.secretsSet[field.id] === true || secretChanged(state.secrets[field.id]) ? 'set' : '';
      continue;
    }
    const parsed = parseField(field, state.raw[field.id] ?? '');
    out[field.id] = parsed.ok ? parsed.value : state.raw[field.id];
  }
  return out;
}

export type SaveBody = {
  values: Record<string, unknown>;
  secrets: Record<string, string | null>;
  expected_version: string;
};
export type LocalProblem = { field: string; reason: ParseProblem; line?: number; column?: number };

/**
 * Only changed, visible fields go to the server, and only secrets the member typed (or chose to clear). A hidden field keeps
 * its stored value and is not sent. A value that does not parse stops the save with a problem on its field, so the server is
 * never sent a guess.
 */
export function buildSaveBody(
  desc: FormDescription,
  state: FormState,
  visible: ReadonlySet<string>,
): { ok: true; body: SaveBody } | { ok: false; problems: LocalProblem[] } {
  const dirty = new Set(dirtyIds(desc, state));
  const values: Record<string, unknown> = {};
  const secrets: Record<string, string | null> = {};
  const problems: LocalProblem[] = [];
  for (const field of desc.fields) {
    if (!dirty.has(field.id) || !visible.has(field.id)) continue;
    if (field.kind === 'secret') {
      const edit = state.secrets[field.id];
      if (edit === undefined) continue;
      secrets[field.id] = edit.mode === 'clear' ? null : edit.mode === 'replace' ? edit.text : null;
      continue;
    }
    const parsed = parseField(field, state.raw[field.id] ?? '');
    if (parsed.ok) values[field.id] = parsed.value;
    else
      problems.push({
        field: field.id,
        reason: parsed.reason,
        ...(parsed.line === undefined ? {} : { line: parsed.line, column: parsed.column }),
      });
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, body: { values, secrets, expected_version: desc.version } };
}

/**
 * After a conflict, "Keep editing" adopts the server's version as the base and keeps the member's own changes: a field the
 * member edited keeps the member's text; every other field takes the server's new value.
 */
export function rebase(oldDesc: FormDescription, state: FormState, fresh: FormDescription): FormState {
  const touched = new Set(dirtyIds(oldDesc, state));
  const next = initialState(fresh);
  const raw: Record<string, Raw> = { ...next.raw };
  const secrets: Record<string, SecretEdit> = { ...next.secrets };
  for (const field of fresh.fields) {
    if (!touched.has(field.id)) continue;
    if (field.kind === 'secret') secrets[field.id] = state.secrets[field.id] ?? { mode: 'unchanged' };
    else if (field.id in state.raw) {
      const kept = state.raw[field.id];
      if (kept !== undefined) raw[field.id] = kept;
    }
  }
  return { raw, secrets };
}
