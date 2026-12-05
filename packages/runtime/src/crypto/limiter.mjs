// Runs at most `max` tasks at once; the rest wait in order.
export function createLimiter(max) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('the limit must be a whole number of at least 1');
  let active = 0;
  let peak = 0;
  const waiting = [];
  const next = () => {
    while (active < max && waiting.length > 0) {
      const { task, resolve, reject } = waiting.shift();
      active += 1;
      peak = Math.max(peak, active);
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          next();
        });
    }
  };
  const limit = (task) =>
    new Promise((resolve, reject) => {
      waiting.push({ task, resolve, reject });
      next();
    });
  limit.stats = () => ({ active, waiting: waiting.length, peak });
  return limit;
}
