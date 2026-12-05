// Five-field cron in UTC: minute hour day-of-month month day-of-week. Fields take *, numbers, lists, ranges and steps; day of
// week 7 is Sunday. When both day fields are restricted a day matches either one, as usual.
const RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function field(text, [low, high], isWeekday) {
  const values = new Set();
  for (const part of text.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (match === null) return null;
    const step = match[2] === undefined ? 1 : Number(match[2]);
    if (step < 1) return null;
    let from = low;
    let to = high;
    if (match[1] !== '*') {
      const [a, b] = match[1].split('-').map(Number);
      from = a;
      to = b ?? (match[2] === undefined ? a : high);
    }
    if (from < low || to > high || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(isWeekday && value === 7 ? 0 : value);
  }
  return values;
}

/** Returns the parsed schedule, or null when the expression is not valid. */
export function parseCron(expression) {
  const parts = String(expression).trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((part, index) => field(part, RANGES[index], index === 4));
  if (sets.some((set) => set === null || set.size === 0)) return null;
  const sorted = (set) => [...set].sort((a, b) => a - b);
  return {
    minute: sorted(sets[0]),
    hour: sorted(sets[1]),
    dom: sets[2],
    month: sets[3],
    dow: sets[4],
    domAny: parts[2] === '*',
    dowAny: parts[4] === '*',
  };
}

/** The first matching minute strictly after `after`, or null when none falls within the next 800 days. */
export function nextCron(spec, after) {
  const start = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  for (let day = 0; day < 800; day += 1) {
    const base = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + day));
    if (!spec.month.has(base.getUTCMonth() + 1)) continue;
    const domOk = spec.dom.has(base.getUTCDate());
    const dowOk = spec.dow.has(base.getUTCDay());
    const dayOk = spec.domAny && spec.dowAny ? true : spec.domAny ? dowOk : spec.dowAny ? domOk : domOk || dowOk;
    if (!dayOk) continue;
    for (const hour of spec.hour) {
      for (const minute of spec.minute) {
        const candidate = new Date(
          Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour, minute),
        );
        if (candidate.getTime() >= start.getTime()) return candidate;
      }
    }
  }
  return null;
}
