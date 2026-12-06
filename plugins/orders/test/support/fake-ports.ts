// A recording stand-in for the steps the reconciliation job calls. By default each step runs the real one, so the
// behavior tests see the real attempt logic; a test can replace a step to script an error or a quick answer.
import { completeAttempt, releaseHold } from '../../src/attempt.ts';
import type { ReconcilePorts } from '../../src/reconcile.ts';

export function fakePorts(overrides: Partial<ReconcilePorts> = {}) {
  const log = { completed: [] as string[], released: [] as string[] };
  const complete = overrides.complete ?? completeAttempt;
  const release = overrides.release ?? releaseHold;
  const ports: ReconcilePorts = {
    async complete(sdk, input) {
      log.completed.push(input.attempt_id);
      return complete(sdk, input);
    },
    async release(sdk, attempt) {
      log.released.push(String(attempt.attempt_id));
      return release(sdk, attempt);
    },
  };
  return { ports, log };
}
