export type CheckStatus = 'passed' | 'warning' | 'failed' | 'not_checked';
export type Doctor = {
  generated_at: string;
  cached: boolean;
  groups: readonly {
    id: string;
    title_key: string;
    checks: readonly { id: string; status: CheckStatus; detail: string }[];
  }[];
  summary: { failed: number; warnings: number };
};
const RANK: Record<CheckStatus, number> = { failed: 3, warning: 2, not_checked: 1, passed: 0 };
export const worst = (statuses: readonly CheckStatus[]): CheckStatus =>
  statuses.reduce<CheckStatus>((a, b) => (RANK[b] > RANK[a] ? b : a), 'passed');
export type Banner = 'all_good' | 'needs_attention' | 'failing';
export function overall(d: Doctor): Banner {
  const w = worst(d.groups.flatMap((g) => g.checks.map((c) => c.status)));
  return w === 'failed' ? 'failing' : w === 'warning' || w === 'not_checked' ? 'needs_attention' : 'all_good';
}
/** Failed and warning rows first inside a group; ties keep the server order. */
export function sortChecks<T extends { status: CheckStatus }>(checks: readonly T[]): T[] {
  return checks
    .map((c, i) => [c, i] as const)
    .sort(([a, i], [b, j]) => RANK[b.status] - RANK[a.status] || i - j)
    .map(([c]) => c);
}
/** Text for a check: the pack wins, the server detail is the fallback. */
export function checkText(
  check: { id: string; status: CheckStatus; detail: string },
  lookup: (key: string) => string | null,
): { detail: string; nextStep: string | null } {
  const nextStep = check.status === 'passed' ? null : lookup(`health.check.${check.id}.next`);
  return { detail: lookup(`health.check.${check.id}.detail`) ?? check.detail, nextStep };
}
export const runUrl = (fresh: boolean): string => (fresh ? '/api/system/doctor?fresh=true' : '/api/system/doctor');
