// Turn maintainer review records into the reviewed label. Only listed reviewers count.

/**
 * @param {{
 *   records: Map<string, { version: string, commit: string, reviewer: string, at: string }[]>,
 *   reviewers: string[],
 *   now: Date,
 * }} input
 * @returns {(entry: { name: string, version: string, source?: { commit?: string } }) => { reviewed: boolean, review?: { at: string, commit: string } }}
 */
export function makeReviewDecision({ records, reviewers, now }) {
  const allowed = new Set(reviewers);
  const nowMs = now.getTime();
  return (entry) => {
    const hit = (records.get(entry.name) ?? []).find(
      (record) =>
        record.version === entry.version &&
        record.commit === entry.source?.commit &&
        allowed.has(record.reviewer) &&
        Date.parse(record.at) <= nowMs,
    );
    return hit ? { reviewed: true, review: { at: hit.at, commit: hit.commit } } : { reviewed: false };
  };
}
