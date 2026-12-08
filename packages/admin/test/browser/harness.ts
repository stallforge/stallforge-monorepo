// Shared helpers for the real-browser specs. Pure functions come first so a unit test can run them without a browser.
import { appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] as const;
const BLOCKING = new Set(['serious', 'critical']);

/** The part of an axe violation this harness reads. Structural, so the axe types are not imported here. */
export type RawViolation = {
  id: string;
  impact?: string | null;
  help: string;
  nodes: readonly { target: readonly unknown[] }[];
};
export type Finding = { rule: string; impact: string; help: string; nodes: number; target: string };
export type RuleException = { page: string; rule: string; reason: string };
export type Split = { blocking: Finding[]; report: Finding[]; excepted: Finding[] };

const toFinding = (v: RawViolation): Finding => ({
  rule: v.id,
  impact: v.impact ?? 'minor',
  help: v.help,
  nodes: v.nodes.length,
  target: String(v.nodes[0]?.target?.[0] ?? ''),
});

/**
 * Serious and critical findings block. Moderate and minor go to the report. A rule listed for this page with a reason is
 * moved to `excepted`, which the report still lists, so an exception never hides a finding.
 */
export function splitFindings(
  violations: readonly RawViolation[],
  pageId: string,
  exceptions: readonly RuleException[] = [],
): Split {
  const out: Split = { blocking: [], report: [], excepted: [] };
  for (const violation of violations) {
    const finding = toFinding(violation);
    const excused = exceptions.some((e) => e.page === pageId && e.rule === violation.id && e.reason.trim() !== '');
    if (excused) out.excepted.push(finding);
    else if (BLOCKING.has(finding.impact)) out.blocking.push(finding);
    else out.report.push(finding);
  }
  return out;
}

export const describeFindings = (findings: readonly Finding[]): string =>
  findings
    .map((f) => `${f.impact} ${f.rule} (${f.nodes} node${f.nodes === 1 ? '' : 's'}, first ${f.target}): ${f.help}`)
    .join('\n');

export type ScanLine = {
  page: string;
  state: string;
  config: string;
  blocking: number;
  report: number;
  excepted: number;
  impacts: Record<string, number>;
};

/** Totals for the end-of-run line the CI log and the summary quote. */
export function totals(lines: readonly ScanLine[]) {
  const impacts: Record<string, number> = {};
  for (const line of lines) for (const [k, v] of Object.entries(line.impacts)) impacts[k] = (impacts[k] ?? 0) + v;
  return {
    scans: lines.length,
    pages: new Set(lines.map((l) => l.page)).size,
    blocking: lines.reduce((n, l) => n + l.blocking, 0),
    impacts,
  };
}

export const outDir = (): string => {
  const dir = process.env.ADMIN_BROWSER_OUT ?? join(tmpdir(), 'admin-browser-out');
  mkdirSync(dir, { recursive: true });
  return dir;
};

export type PolicyViolation = { directive: string; blocked: string; source: string; disposition: string };
export type Watch = {
  violations(): readonly PolicyViolation[];
  problems(): readonly string[];
  expectClean(): void;
};
type IgnoredResponse = { url: RegExp; status: number };

/**
 * Listens before any page script runs. A policy violation, a console error, an uncaught page error, a failed request
 * and an unexpected 4xx or 5xx answer all count as a problem. `ignore` lists answers a view expects (for example the
 * 401 the session probe returns before sign-in), each by URL pattern and status.
 */
export async function watch(page: Page, options: { ignore?: readonly IgnoredResponse[] } = {}): Promise<Watch> {
  const violations: PolicyViolation[] = [];
  const problems: string[] = [];
  const ignore = options.ignore ?? [];
  await page.exposeFunction('__reportViolation', (v: PolicyViolation) => void violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { __reportViolation: (v: unknown) => void }).__reportViolation;
      report({
        directive: event.violatedDirective,
        blocked: event.blockedURI,
        source: event.sourceFile,
        disposition: event.disposition,
      });
    });
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // A 4xx or 5xx also logs a console line; the response listener below owns those so each is judged once.
    if (/^Failed to load resource: the server responded with a status of \d+/.test(text)) return;
    problems.push(`console error: ${text}`);
  });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'failed';
    if (reason === 'net::ERR_ABORTED') return; // a navigation or an unmounted fetch, not a fault
    problems.push(`request failed: ${request.method()} ${request.url()} (${reason})`);
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    if (ignore.some((rule) => rule.status === status && rule.url.test(url))) return;
    problems.push(`response ${status}: ${response.request().method()} ${url}`);
  });
  return {
    violations: () => violations,
    problems: () => problems,
    expectClean() {
      const lines = [
        ...violations.map((v) => `policy violation: ${v.directive} blocked ${v.blocked || '(inline)'} ${v.source}`),
        ...problems,
      ];
      if (lines.length > 0) throw new Error(`the page was not clean:\n${lines.join('\n')}`);
    },
  };
}

export type ScanContext = { page: string; state: string; config: string; exceptions?: readonly RuleException[] };

/**
 * Runs the engine with the four WCAG tag sets, appends one JSON line to the report file outside the repository, and
 * throws when a serious or critical finding is left. Moderate and minor findings are returned for the report.
 */
export async function axe(page: Page, context: ScanContext): Promise<Split> {
  // VERIFY: AxeBuilder is the default export of @axe-core/playwright; withTags and analyze are its documented methods.
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const results = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).analyze();
  const split = splitFindings(results.violations, context.page, context.exceptions ?? []);
  const impacts: Record<string, number> = {};
  for (const f of [...split.blocking, ...split.report]) impacts[f.impact] = (impacts[f.impact] ?? 0) + 1;
  const line: ScanLine = {
    page: context.page,
    state: context.state,
    config: context.config,
    blocking: split.blocking.length,
    report: split.report.length,
    excepted: split.excepted.length,
    impacts,
  };
  appendFileSync(
    join(outDir(), 'axe-report.jsonl'),
    `${JSON.stringify({ ...line, findings: [...split.blocking, ...split.report, ...split.excepted] })}\n`,
  );
  if (split.blocking.length > 0) {
    throw new Error(
      `${context.page} (${context.state}, ${context.config}) has blocking findings:\n${describeFindings(split.blocking)}`,
    );
  }
  return split;
}

/** The policies of the read-only test account. The stack creates the role from this list; the matrix reads it too. */
export const READER_POLICIES = ['setting:read', 'audit:read', 'job:read', 'screen:read', 'role:read'] as const;

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; start the specs through test/browser/start-stack.mjs`);
  return value;
};
export type Account = { email: string; password: string };
export const accounts = (): { owner: Account; reader: Account } => ({
  owner: { email: need('ADMIN_OWNER_EMAIL'), password: need('ADMIN_OWNER_PASSWORD') },
  reader: { email: need('ADMIN_READER_EMAIL'), password: need('ADMIN_READER_PASSWORD') },
});
export const origins = () => ({
  same: need('ADMIN_SAME_ORIGIN'),
  cross: need('ADMIN_CROSS_ORIGIN'),
  blocked: need('ADMIN_BLOCKED_ORIGIN'),
  wrong: need('ADMIN_WRONG_SERVER_ORIGIN'),
  api: need('ADMIN_API_ORIGIN'),
});

/** Fills the sign-in view (labels and button from the sign-in copy) and waits for the main navigation. */
export async function signIn(page: Page, who: Account): Promise<void> {
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
}
