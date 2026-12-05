// Conformance slot names and count: conf_slot_<n>, at most 4 (or CONFORMANCE_SLOTS).
import os from 'node:os';

export const SLOT_PATTERN = /^conf_slot_[0-9]{1,2}$/;
export const TEMPLATE_PATTERN = /^conf_tpl_[0-9]{1,2}$/;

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
  return `conf_slot_${n}`;
}

export function templateNameFor(slot) {
  if (!SLOT_PATTERN.test(slot)) throw new Error('not a slot database name');
  const n = slot.slice('conf_slot_'.length);
  return `conf_tpl_${n}`;
}

export function pickSlot() {
  if (process.env.CONFORMANCE_SLOT) {
    const name = process.env.CONFORMANCE_SLOT;
    if (!SLOT_PATTERN.test(name)) throw new Error('not a slot database name');
    return name;
  }
  const raw = process.env.TEST_WORKER_INDEX ?? '0';
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0) return slotName(0);
  return slotName(index % slotCount());
}

export function assertSlotName(name) {
  if (!SLOT_PATTERN.test(name)) throw new Error('not a slot database name');
  return name;
}
