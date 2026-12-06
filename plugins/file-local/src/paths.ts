// Path rules for the local provider. Paths come from generated ids or from a validated key; nothing is joined unchecked.
import { lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

export function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export const TMP_DIR = '.tmp';
export const META_SUFFIX = '.meta.json';
const MAX_KEY = 512;

/** A key is relative, uses forward slashes, has no empty, dot or dot-dot segment and never reaches the temp folder. */
export function validateKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY)
    throw fail('bad_input', 'the path is not valid');
  if (key.includes('\0') || key.includes('\\') || key.startsWith('/')) throw fail('bad_input', 'the path is not valid');
  const segments = key.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..'))
    throw fail('bad_input', 'the path may not leave the storage root');
  if (segments[0] === TMP_DIR) throw fail('bad_input', 'the path is reserved');
  if (key.endsWith(META_SUFFIX)) throw fail('bad_input', 'the path is reserved');
  return key;
}

const inside = (realRoot: string, candidate: string) => candidate === realRoot || candidate.startsWith(realRoot + sep);

/**
 * The absolute path for a key, checked against the real root. The deepest existing ancestor is resolved through links;
 * a link that leaves the root, or a dangling link at the target, is refused.
 */
export async function resolveInside(realRoot: string, key: unknown): Promise<string> {
  const valid = validateKey(key);
  const target = join(realRoot, ...valid.split('/'));
  let probe = target;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (!inside(realRoot, real)) throw fail('bad_input', 'the path may not leave the storage root');
      return target;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'bad_input') throw error;
      if (code !== 'ENOENT') throw error;
      const link = await lstat(probe).catch(() => null);
      if (link !== null) throw fail('bad_input', 'the path is a broken link');
      const parent = join(probe, '..');
      if (parent === probe || !inside(realRoot, parent))
        throw fail('bad_input', 'the path may not leave the storage root');
      probe = parent;
    }
  }
}
