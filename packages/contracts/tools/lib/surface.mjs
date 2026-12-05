// Helpers for public-surface.json: hashing, reading and writing, the diff and the version rule.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const sha256Text = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function parseSemver(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match) throw new TypeError(`not a version: ${String(version)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export const readSurface = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function writeSurface(file, surface) {
  const entries = [...surface.entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  fs.writeFileSync(file, `${JSON.stringify({ ...surface, entries }, null, 2)}\n`);
}

// A stable entry that is removed, renamed (removed and added), no longer stable or has another hash is breaking.
// Experimental entries may change freely and are only reported.
export function diffSurfaces(oldSurface, newSurface) {
  const next = new Map(newSurface.entries.map((entry) => [entry.id, entry]));
  const breaking = [];
  const experimental = [];
  for (const old of oldSurface.entries) {
    const now = next.get(old.id);
    if (old.stability === 'stable') {
      if (!now) breaking.push({ id: old.id, reason: 'removed' });
      else if (now.stability !== 'stable') breaking.push({ id: old.id, reason: 'no longer stable' });
      else if (now.signature_hash !== old.signature_hash) breaking.push({ id: old.id, reason: 'changed' });
    } else if (!now || now.signature_hash !== old.signature_hash) {
      experimental.push({ id: old.id, reason: now ? 'changed' : 'removed' });
    }
  }
  const known = new Set(oldSurface.entries.map((entry) => entry.id));
  const added = newSurface.entries.filter((entry) => !known.has(entry.id)).map((entry) => entry.id);
  return { breaking, experimental, added };
}

// The body of "### Migration notes" under "## <version>", or null when it is missing, too short or the template text.
export function migrationNote(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = new RegExp(`^## \\[?${version.replaceAll('.', '\\.')}\\]?(\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return null;
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  if (end < 0) end = lines.length;
  const section = lines.slice(start + 1, end);
  const at = section.findIndex((line) => /^### Migration notes\s*$/.test(line));
  if (at < 0) return null;
  let stop = section.findIndex((line, index) => index > at && /^### /.test(line));
  if (stop < 0) stop = section.length;
  const body = section
    .slice(at + 1, stop)
    .join('\n')
    .trim();
  return body.length >= 20 && !body.startsWith('For every change that breaks') ? body : null;
}

export function checkVersionRule({ breaking, oldVersion, newVersion, changelog }) {
  if (breaking.length === 0) return { ok: true, message: 'no breaking change to a stable entry' };
  const [oldMajor, oldMinor] = parseSemver(oldVersion);
  const [newMajor, newMinor] = parseSemver(newVersion);
  if (newMajor > oldMajor) return { ok: true, message: 'breaking change with a major version bump' };
  if (oldMajor === 0 && newMajor === 0 && newMinor > oldMinor) {
    return migrationNote(changelog ?? '', newVersion)
      ? { ok: true, message: 'breaking change with a minor bump and a migration note' }
      : {
          ok: false,
          message: `a breaking change before 1.0 needs a migration note under "## ${newVersion}" and "### Migration notes" in the changelog`,
        };
  }
  return {
    ok: false,
    message:
      oldMajor === 0
        ? 'a breaking change before 1.0 needs a minor version bump'
        : 'a breaking change needs a major version bump',
  };
}
