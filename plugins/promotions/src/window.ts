// Code windows are stored as UTC instants resolved once from store-zone wall-clock text, so the
// request-time check is a plain instant comparison and a daylight saving change cannot move it.
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const DAY_MS = 86_400_000;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export type WindowState = 'open' | 'not_started' | 'ended';

export function assertTimeZone(zone: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch (cause) {
    throw Object.assign(fail('not_configured', 'the time_zone setting is not an IANA zone'), { cause });
  }
  return zone;
}

/** Wall-clock text of an instant in a zone, as YYYY-MM-DDTHH:mm:ss. */
export function wallClockAt(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

export function offsetMs(ms: number, zone: string): number {
  return Date.parse(`${wallClockAt(ms, zone)}Z`) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a store-zone wall-clock time names. A repeated (fall-back) time resolves to the
 * earlier instant; a skipped (spring-forward) time resolves to the first instant after the gap.
 */
export function localToInstant(local: string, zone: string): Date {
  const m = LOCAL.exec(local);
  if (m === null) throw fail('bad_input', 'a local time must look like 2027-03-14T09:30');
  const wall = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  const asUtc = Date.parse(`${wall}Z`);
  if (Number.isNaN(asUtc) || new Date(asUtc).toISOString().slice(0, 19) !== wall) {
    throw fail('bad_input', 'the local time is not a real calendar time');
  }
  const before = asUtc - offsetMs(asUtc - DAY_MS, zone);
  const after = asUtc - offsetMs(asUtc + DAY_MS, zone);
  const valid = [before, after].filter((ms) => wallClockAt(ms, zone) === wall);
  return new Date(valid.length === 0 ? before : Math.min(...valid));
}

/** Start is inclusive, end is exclusive. */
export function windowState(now: Date, window: { starts_at: string | null; ends_at: string | null }): WindowState {
  const t = now.getTime();
  if (window.starts_at !== null && t < Date.parse(window.starts_at)) return 'not_started';
  if (window.ends_at !== null && t >= Date.parse(window.ends_at)) return 'ended';
  return 'open';
}
