import fs from 'node:fs';
import path from 'node:path';

function assertPlain(value, where) {
  if (typeof value === 'string') {
    if (value.length > 80 || value.includes('://')) throw new Error(`${where} holds a long string or an address`);
  } else if (Array.isArray(value)) {
    for (const [i, entry] of value.entries()) assertPlain(entry, `${where}[${i}]`);
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) assertPlain(entry, `${where}.${key}`);
  }
}

/** Writes spike evidence only when a folder is set. Never throws; returns whether a file was written. */
export function writeEvidence(spike, body, dir = process.env.EVIDENCE_DIR) {
  if (!dir) return false;
  try {
    const evidence = {
      format: 1,
      spike,
      produced_at: new Date().toISOString(),
      producer: 'admin csp evidence',
      ...body,
    };
    assertPlain(evidence, 'evidence');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `spike-${spike}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
    return true;
  } catch (error) {
    process.stderr.write(`evidence not written: ${error.message}\n`);
    return false;
  }
}
