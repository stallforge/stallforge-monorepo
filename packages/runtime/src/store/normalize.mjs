// Small value rules shared by every table: time-ordered ids, UTC ISO timestamps, normalized email text.
import { uuidv7 } from '#contracts/src/ids.mjs';

export const newId = () => uuidv7();

export const nowIso = (date = new Date()) => date.toISOString();

// NFC and lower case, so one address cannot be stored twice under different case or composition.
export function normalizeEmail(email) {
  if (typeof email !== 'string') throw new TypeError('email must be text');
  const value = email.normalize('NFC').trim().toLowerCase();
  if (value.length === 0 || value.length > 254) throw new RangeError('email must have 1 to 254 characters');
  return value;
}
