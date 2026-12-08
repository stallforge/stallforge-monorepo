// The rule set for every page. axe-core ships target-size disabled, so it is enabled by name here.
// A rule that is switched off anywhere would let a page pass for the wrong reason, so this file never turns one off.
export const TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);

export function axeOptions() {
  return {
    tags: [...TAGS],
    rules: { 'target-size': { enabled: true } },
  };
}

/** The run options in the shape axe expects. They go to AxeBuilder.options() in one call. */
export function runOptions() {
  const { tags, rules } = axeOptions();
  return { runOnly: { type: 'tag', values: tags }, rules };
}

/**
 * A rule that appears only in inapplicable found nothing to check on this page, which proves nothing.
 * incomplete counts as having run: axe looked and could not decide, and the caller prints those for review.
 */
export function assertRuleRan(results, ruleId) {
  const ran = ['passes', 'violations', 'incomplete'].some((list) =>
    (results[list] ?? []).some((entry) => entry.id === ruleId),
  );
  if (!ran) {
    throw new Error(`axe rule ${ruleId} did not run on this page (inapplicable or missing); the check proved nothing`);
  }
}

/** One readable block per violation, for the failure message. */
export function describeViolations(results) {
  return results.violations
    .map((violation) => {
      const targets = violation.nodes.map((node) => node.target.join(' ')).join('; ');
      return `${violation.id} (${violation.impact}): ${targets}\n  ${violation.helpUrl}`;
    })
    .join('\n');
}
