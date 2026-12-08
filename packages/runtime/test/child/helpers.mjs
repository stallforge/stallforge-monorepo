import { CHILD_PROCESS_MIN, compareVersions } from '../../src/runtime/node-policy.mjs';

export const childAvailable = compareVersions(process.versions.node, CHILD_PROCESS_MIN) >= 0;

export function fakeLimits(over = {}) {
  return {
    timeoutMs: 300,
    blockMs: 60,
    disposeMs: 300,
    breakerThreshold: 5,
    ...over,
  };
}

export function assertPidGone(pid) {
  if (pid == null) return;
  try {
    process.kill(pid, 0);
    throw new Error(`child pid ${pid} is still alive`);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}
