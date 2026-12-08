import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS_RULES = [
  ['margin-left', /(?<![\w-])margin-left\s*:/],
  ['margin-right', /(?<![\w-])margin-right\s*:/],
  ['padding-left', /(?<![\w-])padding-left\s*:/],
  ['padding-right', /(?<![\w-])padding-right\s*:/],
  ['left', /(?<![\w-])left\s*:/],
  ['right', /(?<![\w-])right\s*:/],
  ['border-left', /(?<![\w-])border-left(?:-[a-z]+)?\s*:/],
  ['border-right', /(?<![\w-])border-right(?:-[a-z]+)?\s*:/],
  ['text-align', /(?<![\w-])text-align\s*:\s*(?:left|right)\b/],
  ['float', /(?<![\w-])float\s*:\s*(?:left|right)\b/],
];

const PREFIX = String.raw`(?<=["'\`\s])(?:[\w[\]!-]+:)*`;
const END = String.raw`(?=["'\`\s])`;
const CLASS_RULES = [
  ['ml-', new RegExp(`${PREFIX}-?ml-[\\w./[\\]-]+${END}`)],
  ['mr-', new RegExp(`${PREFIX}-?mr-[\\w./[\\]-]+${END}`)],
  ['pl-', new RegExp(`${PREFIX}pl-[\\w./[\\]-]+${END}`)],
  ['pr-', new RegExp(`${PREFIX}pr-[\\w./[\\]-]+${END}`)],
  ['left-', new RegExp(`${PREFIX}-?left-[\\w./[\\]-]+${END}`)],
  ['right-', new RegExp(`${PREFIX}-?right-[\\w./[\\]-]+${END}`)],
  ['text-left', new RegExp(`${PREFIX}text-left${END}`)],
  ['text-right', new RegExp(`${PREFIX}text-right${END}`)],
  ['rounded-l', new RegExp(`${PREFIX}rounded-l(?:-[\\w[\\]./-]+)?${END}`)],
  ['rounded-r', new RegExp(`${PREFIX}rounded-r(?:-[\\w[\\]./-]+)?${END}`)],
  ['border-l', new RegExp(`${PREFIX}border-l(?:-[\\w[\\]./-]+)?${END}`)],
  ['border-r', new RegExp(`${PREFIX}border-r(?:-[\\w[\\]./-]+)?${END}`)],
];

const blank = (text) => text.replace(/[^\n]/g, ' ');

export function scanText(file, text) {
  const isCss = file.endsWith('.css');
  if (!isCss && !file.endsWith('.tsx')) return [];
  let code = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (!isCss) code = code.replace(/(^|[^:])(\/\/.*)$/gm, (_all, lead, comment) => lead + blank(comment));
  const findings = [];
  code.split('\n').forEach((line, index) => {
    for (const [rule, pattern] of isCss ? CSS_RULES : CLASS_RULES) {
      const hit = pattern.exec(line);
      if (hit !== null) findings.push({ file, line: index + 1, rule, text: hit[0].trim() });
    }
  });
  return findings;
}

export const scan = (files) => files.flatMap(({ path: file, text }) => scanText(file, text));

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(css|tsx)$/.test(entry.name)) yield full;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv
    .slice(2)
    .flatMap((dir) => [...walk(dir)].map((file) => ({ path: file, text: fs.readFileSync(file, 'utf8') })));
  const findings = scan(files);
  for (const f of findings) {
    process.stderr.write(`${f.file}:${f.line} physical "${f.text}" (${f.rule}); use the logical form\n`);
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}
