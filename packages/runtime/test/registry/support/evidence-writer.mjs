import crypto from 'node:crypto';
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

export function writeEvidence(spike, body, dir = process.env.EVIDENCE_DIR) {
  if (!dir) return false;
  try {
    const evidence = {
      format: 1,
      spike,
      produced_at: new Date().toISOString(),
      producer: 'install flow test',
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

export function snapshotTree(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.set(path.relative(root, full), crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

export function changedPaths(before, after) {
  let n = 0;
  for (const [file, hash] of after) if (before.get(file) !== hash) n += 1;
  for (const file of before.keys()) if (!after.has(file)) n += 1;
  return n;
}
