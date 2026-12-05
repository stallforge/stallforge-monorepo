// Keeps slots.json and specs/slot-<name>.md in step with slot-shapes/<name>.json.
// Usage: node tools/slot-shapes-sync.mjs --write|--check [--allow-missing] [--root <folder>]
// --allow-missing is for work in progress: a slot without a shape file is then not a problem.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { checkShape, exampleOf } from '../src/slot-shapes/index.mjs';
import { parseRoot } from './lib/scan.mjs';

export const REGISTRY_NOTE =
  'Every slot is experimental until two implementations exist. handlers lists the handler names of slot-shapes/<slot>.json and is kept equal to it by tools/slot-shapes-sync.mjs.';
const INTRO =
  'All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.';
const cell = (text) => text.replaceAll('|', '\\|');
const show = (spec) => (typeof spec === 'string' ? spec : JSON.stringify(spec));
const fieldList = (fields) =>
  Object.entries(fields)
    .map(([name, spec]) => `\`${cell(`${name}: ${show(spec)}`)}\``)
    .join(', ') || 'none';
const title = (slot) => `${slot[0].toUpperCase()}${slot.slice(1).replaceAll('-', ' ')}`;

export function renderSpec(shape, slot) {
  const lines = [
    `# ${title(shape.slot)} slot contract (version ${shape.contract_version}, experimental)`,
    '',
    shape.summary,
    '',
    `The slot has mode \`${slot.mode}\`${slot.scope ? ` and is scoped per ${slot.scope}` : ''}. Built-in default: ${slot.built_in_default}.`,
    `This file is generated from \`slot-shapes/${shape.slot}.json\` by \`tools/slot-shapes-sync.mjs\`. Do not edit it by hand.`,
    '',
    INTRO,
    '',
    '## Handlers',
    '',
    '| Handler | What it does | Input | Output | Errors |',
    '| --- | --- | --- | --- | --- |',
    ...shape.handlers.map(
      (h) =>
        `| \`${h.name}\` | ${cell(h.summary)} | ${fieldList(h.input)} | ${fieldList(h.output)} | ${h.errors.map((c) => `\`${c}\``).join(', ') || 'none'} |`,
    ),
    '',
    '## Examples',
    '',
    ...shape.handlers.map((h) => {
      const example = exampleOf(shape, h);
      return `- \`${h.name}\`: input \`${JSON.stringify(example.input)}\`, output \`${JSON.stringify(example.output)}\``;
    }),
    '',
    '## Rules',
    '',
    ...shape.rules.map((rule) => `- ${rule}`),
    '',
  ];
  if (shape.events.length > 0) lines.push('## Events', '', ...shape.events.map((name) => `- \`${name}\``), '');
  lines.push('## Plugin cases', '', ...shape.cases.map((kase) => `- \`${kase.id}\`: ${kase.summary}`), '');
  return lines.join('\n');
}

export function readShapes(root) {
  const dir = path.join(root, 'slot-shapes');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
}

// Returns { problems, files }: files maps a relative path to the text it must have.
export function expectedFiles(root, { allowMissing = false } = {}) {
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'slots.json'), 'utf8'));
  const shapes = readShapes(root);
  const problems = [];
  if (!allowMissing)
    for (const slot of registry.slots)
      if (!shapes.some((shape) => shape.slot === slot.name))
        problems.push(`${slot.name}: there is no slot-shapes/${slot.name}.json`);
  for (const shape of shapes) problems.push(...checkShape(shape, { slots: registry.slots }));
  const files = new Map();
  const slots = registry.slots.map((slot) => {
    const shape = shapes.find((item) => item.slot === slot.name);
    if (!shape) return slot;
    if (problems.length === 0) files.set(`specs/slot-${slot.name}.md`, renderSpec(shape, slot));
    return { ...slot, handlers: shape.handlers.map((handler) => handler.name) };
  });
  files.set('slots.json', `${JSON.stringify({ ...registry, note: REGISTRY_NOTE, slots }, null, 2)}\n`);
  return { problems, files };
}

export function differences(root, options) {
  const { problems, files } = expectedFiles(root, options);
  for (const [rel, text] of files) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      problems.push(`${rel}: is missing, run npm run slot-shapes:write`);
      continue;
    }
    const actual = fs.readFileSync(file, 'utf8');
    const same = rel.endsWith('.json') ? isDeepStrictEqual(JSON.parse(actual), JSON.parse(text)) : actual === text;
    if (!same) problems.push(`${rel}: is out of date, run npm run slot-shapes:write`);
  }
  return problems;
}

// Writes the files and returns []; when a shape has problems nothing is written and the problems are returned.
export function writeFiles(root, options) {
  const { problems, files } = expectedFiles(root, options);
  if (problems.length > 0) return problems;
  for (const [rel, text] of files) fs.writeFileSync(path.join(root, rel), text);
  return [];
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const options = { allowMissing: process.argv.includes('--allow-missing') };
  const write = process.argv.includes('--write');
  const problems = write ? writeFiles(root, options) : differences(root, options);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(
    write ? 'slots.json and the slot specs were written' : 'slot shapes, slots.json and the slot specs are current',
  );
}
