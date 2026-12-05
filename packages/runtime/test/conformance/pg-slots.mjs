// Conformance slot names: sft_<short-run-id>_slot_<n>, at most 4 (or CONFORMANCE_SLOTS).
import { randomBytes } from 'node:crypto';
import os from 'node:os';

export const SLOT_PATTERN = /^sft_[0-9a-f]{8}_slot_[0-9]{1,2}$/;
export const TEMPLATE_PATTERN = /^sft_[0-9a-f]{8}_tpl_[0-9]{1,2}$/;

let cachedShortId = null;

export function conformanceShortId() {
  if (process.env.CONFORMANCE_RUN_ID) {
    const id = process.env.CONFORMANCE_RUN_ID;
    if (!/^[0-9a-f]{8}$/.test(id)) throw new Error('CONFORMANCE_RUN_ID must be 8 hex characters');
    return id;
  }
  if (cachedShortId === null) cachedShortId = randomBytes(4).toString('hex');
  return cachedShortId;
}

export function slotCount() {
  const raw = process.env.CONFORMANCE_SLOTS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 16) throw new Error('CONFORMANCE_SLOTS must be an integer from 1 to 16');
    return n;
  }
  return Math.min(4, os.availableParallelism?.() ?? os.cpus().length);
}

export function slotName(index) {
  const n = Number(index);
  if (!Number.isInteger(n) || n < 0 || n > 99) throw new Error('not a slot index');
  return `sft_${conformanceShortId()}_slot_${n}`;
}

export function templateNameFor(slot) {
  if (!SLOT_PATTERN.test(slot)) throw new Error('not a slot database name');
  const match = /^sft_([0-9a-f]{8})_slot_([0-9]{1,2})$/.exec(slot);
  if (!match) throw new Error('not a slot database name');
  return `sft_${match[1]}_tpl_${match[2]}`;
}

export function pickSlot() {
  if (process.env.CONFORMANCE_SLOT) {
    const name = process.env.CONFORMANCE_SLOT;
    if (!SLOT_PATTERN.test(name)) throw new Error('not a slot database name');
    return name;
  }
  const raw = process.env.TEST_WORKER_INDEX ?? process.env.CONFORMANCE_SLOT_INDEX ?? '0';
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0) return slotName(0);
  return slotName(index % slotCount());
}

export function assertSlotName(name) {
  if (!SLOT_PATTERN.test(name)) throw new Error('not a slot database name');
  return name;
}
