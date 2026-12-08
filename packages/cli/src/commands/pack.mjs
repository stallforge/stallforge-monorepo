// Packs a folder written by publish into one file for offline installs. Nothing is sent anywhere.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { packBundle } from '#contracts/src/registry/bundle-file.mjs';
import { sha256, verifyBundle } from '../lib/bundle.mjs';
import { UsageError } from '../lib/usage.mjs';

export const BUNDLE_EXTENSION = '.plugin-bundle';

function readFolder(dir) {
  const files = [];
  for (const relative of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const full = path.join(dir, relative);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`${relative} is a link; a bundle holds plain files only`);
    if (stat.isFile()) files.push({ path: relative.split(path.sep).join('/'), bytes: fs.readFileSync(full) });
  }
  return files;
}

/** @param {string[]} argv @param {{ cwd: string, out: (line: string) => void, err: (line: string) => void }} ctx */
export async function pack(argv, ctx) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: 'string' }, force: { type: 'boolean' } },
  });
  if (positionals.length !== 1) throw new UsageError('pack needs the bundle folder written by publish');
  const dir = path.resolve(ctx.cwd, positionals[0]);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new UsageError(`"${positionals[0]}" is not a folder`);
  }
  const verified = verifyBundle(dir);
  if (!verified.ok) {
    for (const problem of verified.problems) ctx.err(`error: ${problem}`);
    ctx.err('pack stopped, nothing was written');
    return 1;
  }
  let packed;
  try {
    packed = packBundle(readFolder(dir));
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    ctx.err(`error: ${err.message}`);
    ctx.err('pack stopped, nothing was written');
    return 1;
  }
  const target = path.resolve(
    ctx.cwd,
    values.out ?? `${verified.entry.name}-${verified.entry.version}${BUNDLE_EXTENSION}`,
  );
  try {
    fs.writeFileSync(target, packed, { flag: values.force ? 'w' : 'wx' });
  } catch (error) {
    const err = /** @type {{ code?: string }} */ (error);
    if (err.code !== 'EEXIST') throw error;
    ctx.err(`error: ${path.basename(target)} exists; pass --force to replace it`);
    return 1;
  }
  ctx.out(`${verified.entry.name}: wrote ${target} (${packed.length} bytes, sha256 ${sha256(packed)})`);
  return 0;
}
