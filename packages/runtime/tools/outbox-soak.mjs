#!/usr/bin/env node
// Short soak for the domain event outbox. Prints JSON and exits 1 on real loss.
import { pathToFileURL } from 'node:url';
import { analyze, verdict } from './lib/outbox-analyze.mjs';

export { analyze, verdict };

function numArg(args, name, fallback) {
  const envName = name === 'seconds' ? 'SOAK_SECONDS' : name === 'drain-seconds' ? 'SOAK_DRAIN_SECONDS' : null;
  if (envName && process.env[envName]) return Number(process.env[envName]);
  const flag = `--${name}`;
  return Number(args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
}

async function main() {
  const args = process.argv.slice(2);
  const seconds = numArg(args, 'seconds', 5);
  const writers = numArg(args, 'writers', 4);
  const scopes = numArg(args, 'scopes', 2);
  const drainSeconds = numArg(args, 'drain-seconds', Math.max(120, seconds));
  if (!process.env.PG_PLUGIN_BUNDLE || !process.env.PG_TEST_URL) {
    console.error('PG_PLUGIN_BUNDLE and PG_TEST_URL are required');
    process.exit(2);
  }
  const { runSoak } = await import('./lib/outbox-soak-run.mjs');
  const result = await runSoak({
    seconds,
    writers,
    scopes,
    drainMs: drainSeconds * 1000,
  });
  console.log(JSON.stringify(result));
  if (!result.ok) {
    console.error(`soak failed: ${result.reasons.join('; ')}`);
    process.exit(1);
  }
  process.exit(0);
}

const entry = process.argv[1] && pathToFileURL(process.argv[1]).href;
if (import.meta.url === entry) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
