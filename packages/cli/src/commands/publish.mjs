import path from 'node:path';
import { parseArgs } from 'node:util';
import { writeBundle } from '../lib/bundle.mjs';
import { checkPlugin } from '../lib/check.mjs';
import { report } from '../lib/report.mjs';
import { UsageError } from '../lib/usage.mjs';

const TAG = /^[A-Za-z0-9._/-]{1,100}$/;

// Builds twice, refuses on any problem, then writes the bundle folder. Nothing is pushed or sent anywhere.
export async function publish(argv, ctx) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: 'string' }, 'source-tag': { type: 'string' } },
  });
  if (values['source-tag'] !== undefined && !TAG.test(values['source-tag']))
    throw new UsageError(`"${values['source-tag']}" is not a valid source tag`);
  const dir = path.resolve(ctx.cwd, positionals[0] ?? '.');
  const result = await checkPlugin(dir, { builds: 2 });
  report(ctx, result);
  if (result.errors.length > 0 || !result.bundle) {
    ctx.err(`${result.name}: publish stopped, nothing was written`);
    return 1;
  }
  const written = writeBundle({
    outRoot: path.resolve(dir, values.out ?? 'dist'),
    raw: result.raw,
    manifest: result.manifest,
    bundle: result.bundle,
    sourceTag: values['source-tag'] ?? null,
    sourceDir: dir,
  });
  const { entry } = written;
  ctx.out(`${result.name}: wrote ${written.dir}`);
  ctx.out(
    `${result.name}: bundle sha256 ${entry.bundle.sha256} (${entry.bundle.bytes} bytes), manifest sha256 ${entry.manifest.sha256}`,
  );
  ctx.out(
    `${result.name}: two clean builds matched byte for byte (${entry.toolchain.bundler} ${entry.toolchain.version})`,
  );
  return 0;
}
