import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEYS = [
  'format',
  'spike',
  'produced_at',
  'producer',
  'happy',
  'refusals',
  'writes_before_verify',
  'install_scripts_run',
  'detach',
  'revocation',
  'install_ms',
  'bundle_kb',
];

function plainStrings(value, where, problems) {
  if (typeof value === 'string') {
    if (value.length > 80) problems.push(`${where} is longer than 80 characters`);
    if (value.includes('://')) problems.push(`${where} holds an address`);
  } else if (Array.isArray(value)) {
    for (const [i, entry] of value.entries()) plainStrings(entry, `${where}[${i}]`, problems);
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) plainStrings(entry, `${where}.${key}`, problems);
  }
}

function uniqueNames(rows, field, problems, label) {
  const names = rows.map((row) => row?.[field]);
  if (new Set(names).size !== names.length) problems.push(`${label} names are not unique`);
}

export function checkEvidence(file) {
  let evidence;
  try {
    evidence = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('the evidence file is missing or is not JSON');
  }
  const problems = [];
  const keys = Object.keys(evidence).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...KEYS].sort())) problems.push('the key set is not the agreed one');
  if (evidence.format !== 1) problems.push('format is not 1');
  if (evidence.spike !== '11') problems.push('spike is not "11"');
  if (!(Date.parse(evidence.produced_at) <= Date.now())) problems.push('produced_at is missing or in the future');
  const happy = Array.isArray(evidence.happy) ? evidence.happy : [];
  const refusals = Array.isArray(evidence.refusals) ? evidence.refusals : [];
  if (happy.length < 7) problems.push('fewer than seven happy steps');
  if (refusals.length < 7) problems.push('fewer than seven refusals');
  if (refusals.filter((row) => row?.changed_bytes === true).length < 3)
    problems.push('fewer than three changed-byte refusals');
  uniqueNames(happy, 'step', problems, 'happy step');
  uniqueNames(refusals, 'case', problems, 'refusal case');
  for (const key of ['writes_before_verify', 'install_scripts_run', 'install_ms', 'bundle_kb']) {
    if (typeof evidence[key] !== 'number') problems.push(`${key} is not a number`);
  }
  plainStrings(evidence, 'evidence', problems);
  if (problems.length) throw new Error(problems.join('; '));
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    checkEvidence(process.argv[2]);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
