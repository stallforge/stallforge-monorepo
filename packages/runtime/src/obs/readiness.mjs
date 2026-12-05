// Named readiness checks with a time limit each. Error text goes to the log, never to the caller.
import { silentLogger } from './log.mjs';

export function createReadiness({ timeoutMs = 2000, logger = silentLogger } = {}) {
  const checks = [];
  return {
    add(name, check) {
      if (checks.some((c) => c.name === name)) throw new Error(`readiness check exists: ${name}`);
      checks.push({ name, check });
    },
    async run() {
      const results = await Promise.all(
        checks.map(async ({ name, check }) => {
          let timer;
          try {
            const limit = new Promise((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
            });
            const outcome = await Promise.race([Promise.resolve().then(check), limit]);
            return { name, ok: outcome?.ok === true, detail: outcome?.detail ?? null };
          } catch (error) {
            logger.warn('readiness_check_failed', { check: name, error });
            return { name, ok: false, detail: 'check failed' };
          } finally {
            clearTimeout(timer);
          }
        }),
      );
      return { ok: results.every((r) => r.ok), checks: results };
    },
  };
}
