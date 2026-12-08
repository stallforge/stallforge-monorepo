// Which Node versions the runtime supports and which features a given Node disables. The doctor command prints this.
export const NODE_FLOOR = '24.15.0';
export const CHILD_PROCESS_MIN = '25.0.0';

export function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function assessNode({ version = process.versions.node, bun = process.versions.bun ?? null } = {}) {
  const major = Number(String(version).split('.')[0]);
  const floorMet = compareVersions(version, NODE_FLOOR) >= 0;
  const disabled = [];
  const notes = [];
  if (bun) disabled.push({ feature: 'bun', reason: 'Bun is best-effort and not supported; run the runtime on Node' });
  if (compareVersions(version, CHILD_PROCESS_MIN) < 0) {
    disabled.push({
      feature: 'child-process-plugins',
      reason: `unreviewed plugins are refused on this Node because the child process runs under the Node permission model with network access denied, which needs Node ${CHILD_PROCESS_MIN} or later; run the image on Node 26 to use them; official and reviewed plugins run in-process and are not affected`,
    });
  }
  const lts = major % 2 === 0;
  if (!lts) notes.push(`Node ${major} is not a long-term-support line; use 24 or 26`);
  if (!floorMet) notes.push(`Node ${version} is older than the supported floor ${NODE_FLOOR}`);
  return { runtime: bun ? 'bun' : 'node', version, major, floorMet, lts, supported: !bun && floorMet, disabled, notes };
}

export function assertNodeSupported(options) {
  const result = assessNode(options);
  if (!result.supported) {
    const why =
      result.runtime === 'bun' ? 'Bun is not supported' : `Node ${result.version} is older than ${NODE_FLOOR}`;
    throw new Error(`unsupported runtime: ${why}`);
  }
  return result;
}
