import crypto from 'node:crypto';

export const MAX_IDENTIFIER = 63;

// p_<plugin>__<table>, the text the SQLite loader has always used. PostgreSQL cuts identifiers at 63 bytes, so a longer
// name keeps its start and ends with a hash of the pair: still unique and stable, and never silently truncated.
export function physicalTableName(plugin, table) {
  const full = `p_${plugin.replaceAll('-', '_')}__${table}`;
  if (full.length <= MAX_IDENTIFIER) return full;
  const hash = crypto.createHash('sha256').update(`${plugin}\u0000${table}`).digest('hex').slice(0, 10);
  return `${full.slice(0, MAX_IDENTIFIER - 11)}_${hash}`;
}
