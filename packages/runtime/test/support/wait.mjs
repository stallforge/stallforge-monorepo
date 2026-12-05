const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll until predicate yields a truthy value.
 * A number as the second argument is the timeout (legacy worker helper shape).
 */
export async function waitFor(predicate, options = {}) {
  const opts = typeof options === 'number' ? { timeout: options } : options;
  const { timeout = 10_000, interval = 10, description = 'condition', rethrow = false } = opts;
  const started = Date.now();
  for (;;) {
    let value;
    try {
      value = await predicate();
    } catch (error) {
      if (rethrow) throw error;
    }
    if (value) return value;
    if (Date.now() - started > timeout) {
      throw new Error(`waitFor timed out after ${timeout} ms: ${description}`);
    }
    await sleep(interval);
  }
}

export async function waitForTicks(readCounter, n = 1, options = {}) {
  const start = await readCounter();
  return waitFor(async () => (await readCounter()) - start >= n, {
    description: `${n} tick(s)`,
    ...options,
  });
}
