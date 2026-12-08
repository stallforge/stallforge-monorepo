// Read-only dependency audit on the plugin lockfile. Never runs install scripts.
import fs from 'node:fs';
import path from 'node:path';
import { fail, pass } from './license.mjs';

const AUDIT_ARGS = Object.freeze(['audit', '--omit=dev', '--audit-level=high', '--json']);

function lockfilePath(sourceDir) {
  for (const name of ['package-lock.json', 'npm-shrinkwrap.json']) {
    const full = path.join(sourceDir, name);
    try {
      const st = fs.lstatSync(full);
      if (st.isFile() && !st.isSymbolicLink()) return full;
    } catch {
      // try next
    }
  }
  return null;
}

function countHighOrAbove(body) {
  const meta = body?.metadata?.vulnerabilities;
  if (!meta || typeof meta !== 'object') return null;
  const high = Number(meta.high ?? 0);
  const critical = Number(meta.critical ?? 0);
  if (!Number.isFinite(high) || !Number.isFinite(critical)) return null;
  return high + critical;
}

export function auditArgs() {
  return [...AUDIT_ARGS];
}

export async function checkDependencyAudit({ sourceDir, runners }) {
  const pkg = path.join(sourceDir, 'package.json');
  let hasPkg = false;
  try {
    const st = fs.lstatSync(pkg);
    hasPkg = st.isFile() && !st.isSymbolicLink();
  } catch {
    hasPkg = false;
  }
  if (!hasPkg) return pass('dependency-audit', 'no dependencies');

  if (!lockfilePath(sourceDir)) {
    return fail('dependency-audit', 'commit your lockfile');
  }

  let result;
  try {
    result = await runners.npm(AUDIT_ARGS, { cwd: sourceDir, timeoutMs: 120_000 });
  } catch {
    return fail('dependency-audit', 'audit could not run');
  }

  if (result.code === 0) return pass('dependency-audit', 'npm audit is clean at high and above');

  let body;
  try {
    body = JSON.parse(result.stdout || '{}');
  } catch {
    return fail('dependency-audit', 'audit could not run');
  }
  const count = countHighOrAbove(body);
  if (count === null) return fail('dependency-audit', 'audit could not run');
  return fail(
    'dependency-audit',
    `npm audit found ${count} high or critical advisories; fix them or pin a safe version`,
  );
}
