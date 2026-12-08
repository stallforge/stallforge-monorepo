// Plain-language gate reports for contributors.

function orderChecks(checks) {
  const rank = (row) => (row.status === 'fail' ? 0 : row.status === 'skip' ? 1 : 2);
  return [...checks].sort((a, b) => rank(a) - rank(b) || 0);
}

export function formatGateText(result) {
  const lines = [];
  const head = result.ok
    ? `${result.name}@${result.version}: gate passed`
    : `${result.name}@${result.version}: gate failed`;
  lines.push(head);
  for (const check of orderChecks(result.checks)) {
    lines.push(`${check.status} ${check.id}: ${check.message}`);
  }
  return lines.join('\n');
}

export function formatGateJson(result) {
  return `${JSON.stringify(result, null, 2)}\n`;
}

export function formatGateReport(result, format = 'text') {
  return format === 'json' ? formatGateJson(result) : formatGateText(result);
}
