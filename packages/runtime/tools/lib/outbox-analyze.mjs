/** Pure analyzer for soak deliveries: [{ entity, version, at }]. */

/**
 * A repeated entity+version is redelivery (at-least-once). Ordering is judged on
 * the first delivery of each version only.
 * @param {{ entity: string, version: number, at?: number }[]} deliveries
 */
export function analyze(deliveries) {
  const seen = new Set();
  /** @type {Map<string, number>} */
  const firstVersion = new Map();
  let order_violations = 0;
  let redelivered = 0;
  let delivered = 0;

  for (const row of deliveries) {
    const key = `${row.entity}:${row.version}`;
    if (seen.has(key)) {
      redelivered += 1;
      continue;
    }
    seen.add(key);
    delivered += 1;
    const prev = firstVersion.get(row.entity) ?? 0;
    if (row.version !== prev + 1) order_violations += 1;
    firstVersion.set(row.entity, Math.max(prev, row.version));
  }

  return {
    delivered,
    redelivered,
    order_violations,
    entities: firstVersion.size,
  };
}

/**
 * Ground-truth verdict after drain. lost = committed - delivered - pending - dead.
 * @param {{
 *   committed: number,
 *   delivered: number,
 *   pending: number,
 *   dead: number,
 *   order_violations: number,
 *   drained: boolean,
 * }} input
 */
export function verdict(input) {
  const lost = input.committed - input.delivered - input.pending - input.dead;
  /** @type {string[]} */
  const reasons = [];
  if (lost > 0) reasons.push(`lost ${lost}`);
  if (input.dead > 0) reasons.push(`dead ${input.dead}`);
  if (input.order_violations > 0) reasons.push(`order violations ${input.order_violations}`);
  if (input.pending > 0 && !input.drained) reasons.push(`pending ${input.pending} after drain timeout`);
  return { lost, ok: reasons.length === 0, reasons };
}
