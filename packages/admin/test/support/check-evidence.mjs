import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEYS = ['format', 'spike', 'produced_at', 'producer', 'browser', 'shell', 'tier3', 'kit', 'control'];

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

function num(value, where, problems) {
  if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
    problems.push(`${where} must be a number of zero or more`);
  }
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
  if (evidence.spike !== '08') problems.push('spike is not "08"');
  if (!(Date.parse(evidence.produced_at) <= Date.now())) problems.push('produced_at is missing or in the future');
  if (typeof evidence.producer !== 'string' || evidence.producer.length === 0) problems.push('producer is missing');
  if (typeof evidence.browser !== 'string' || evidence.browser.length === 0) problems.push('browser is missing');
  const shell = evidence.shell ?? {};
  for (const key of ['csp_violations', 'react_instances', 'inline_script_bodies_besides_import_map', 'first_load_kb']) {
    num(shell[key], `shell.${key}`, problems);
  }
  const tier3 = evidence.tier3 ?? {};
  if (typeof tier3.rendered !== 'boolean') problems.push('tier3.rendered must be a boolean');
  num(tier3.module_kb, 'tier3.module_kb', problems);
  const rows = Array.isArray(evidence.kit?.components) ? evidence.kit.components : null;
  if (rows === null) problems.push('kit.components must be a list');
  else {
    if (rows.length < 10) problems.push('fewer than ten kit components');
    for (const [i, row] of rows.entries()) {
      if (typeof row?.name !== 'string' || row.name.length === 0) problems.push(`kit.components[${i}].name is missing`);
      num(row?.violations, `kit.components[${i}].violations`, problems);
    }
  }
  const control = evidence.control ?? {};
  num(control.violations, 'control.violations', problems);
  num(control.bundled_react_instances, 'control.bundled_react_instances', problems);
  if (typeof control.violations === 'number' && control.violations < 1) {
    problems.push('control.violations must be at least 1');
  }
  if (typeof control.bundled_react_instances === 'number' && control.bundled_react_instances !== 2) {
    problems.push('control.bundled_react_instances must be 2');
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
