// Pure boot table: the caller gathers the facts.
/**
 * @param {{
 *   firstInstall: boolean,
 *   connectionFile?: boolean,
 *   fileTargetGeneration?: number | null,
 *   record?: { provider: string, state: string } | null,
 *   candidate?: boolean,
 *   activeReachable?: boolean,
 * }} input
 */
export function decideBoot({
  firstInstall,
  connectionFile = false,
  fileTargetGeneration = null,
  record = null,
  candidate = false,
  activeReachable = true,
}) {
  if (record === null) {
    if (firstInstall && connectionFile && fileTargetGeneration !== null)
      return {
        action: 'refuse_wiped_volume',
        reason: 'the configured database already holds a system generation but this volume has no boot record',
      };
    return { action: 'setup' };
  }
  if (record.provider === 'sqlite') {
    if (record.state === 'migrating' || candidate) return { action: 'recover_cutover' };
    return record.state === 'active'
      ? { action: 'normal' }
      : { action: 'refuse', reason: `boot record state ${record.state}` };
  }
  if (record.provider === 'postgres' && record.state === 'active')
    return activeReachable ? { action: 'postgres' } : { action: 'degraded', reason: 'database_unreachable' };
  return { action: 'refuse', reason: `boot record ${record.provider} ${record.state}` };
}

/** Returns the boot record when the table exists, otherwise null. */
export async function peekBoot(raw) {
  const found = await raw.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", ['boot_record']);
  if (found === null) return null;
  const { readBootRecord } = await import('../store/boot-record.mjs');
  return readBootRecord(raw);
}
