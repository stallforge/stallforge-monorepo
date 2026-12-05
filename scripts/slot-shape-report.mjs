// Runs every slot suite of the registry on its reference plugin and prints a JSON report; a slot whose suite reports the shape
// result as not run is "pending". Usage: node scripts/slot-shape-report.mjs [--sdk <folder>] [--contracts <folder>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const flagValue = (argv, name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};

export function summarizeSuite(slot, outcome) {
  const results = outcome?.results ?? [];
  return {
    slot,
    ok: outcome?.ok === true,
    pending: results.some((item) => item.id === 'shape' && item.status === 'not_run'),
    failed: results.filter((item) => item.status === 'fail').map((item) => item.id),
  };
}

async function main(argv) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.join(here, '..');
  const sdk = path.resolve(flagValue(argv, '--sdk') ?? path.join(root, 'packages/plugin-sdk'));
  const contracts = path.resolve(flagValue(argv, '--contracts') ?? path.join(root, 'packages/contracts'));
  const names = JSON.parse(fs.readFileSync(path.join(contracts, 'slots.json'), 'utf8')).slots.map((slot) => slot.name);
  const { runSlotSuite } = await import(pathToFileURL(path.join(sdk, 'src/slot-suite.mjs')).href);
  const { referenceDir } = await import(pathToFileURL(path.join(sdk, 'tools/lib/reference.mjs')).href);
  const slots = [];
  for (const name of names) slots.push(summarizeSuite(name, await runSlotSuite(name, referenceDir(sdk, name))));
  console.log(JSON.stringify({ slots }, null, 2));
  return slots.every((item) => item.ok && !item.pending) ? 0 : 1;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
