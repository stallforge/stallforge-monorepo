// Image allow-list for official plugins shipped in the container image. Absent file means the check is off.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HEX64 = /^[0-9a-f]{64}$/;

/** Path of image-plugins.json next to the runtime root (parent of the default image plugins folder). */
export function defaultImagePinsFile() {
  return fileURLToPath(new URL('../../image-plugins.json', import.meta.url));
}

/**
 * @param {string} [file]
 * @returns {{ pins: Map<string, string>, problems: string[] } | null}
 */
export function readImagePins(file = defaultImagePinsFile()) {
  if (!fs.existsSync(file)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { pins: new Map(), problems: ['image-plugins.json is not valid JSON'] };
  }
  const problems = [];
  if (raw?.format !== 1) problems.push('image-plugins.json format must be 1');
  if (!Array.isArray(raw?.plugins)) {
    problems.push('image-plugins.json plugins must be an array');
    return { pins: new Map(), problems };
  }
  const pins = new Map();
  for (const [index, entry] of raw.plugins.entries()) {
    const name = entry?.name;
    const sha256 = entry?.sha256;
    if (typeof name !== 'string' || name === '') {
      problems.push(`plugins[${index}] is missing a name`);
      continue;
    }
    if (typeof sha256 !== 'string' || !HEX64.test(sha256)) {
      problems.push(`plugins[${index}] (${name}) has a bad sha256`);
      continue;
    }
    if (pins.has(name)) {
      problems.push(`plugins[${index}] duplicates the name ${name}`);
      continue;
    }
    pins.set(name, sha256);
  }
  return { pins, problems };
}

/**
 * @param {Map<string, string> | null | undefined} pins
 * @param {{ name: string, type?: string, sha256?: string | null }} plugin
 * @returns {string | null} refusal message, or null when the plugin may load
 */
export function checkImagePin(pins, { name, type, sha256 }) {
  if (pins == null) return null;
  const expected = pins.get(name);
  if (expected === undefined) {
    if (type === 'database') {
      return `image pin missing for database plugin ${name}`;
    }
    return null;
  }
  const actual = typeof sha256 === 'string' ? sha256 : '';
  if (actual !== expected) {
    return `image pin mismatch for ${name}: bundle ${actual.slice(0, 12) || '(none)'} vs pin ${expected.slice(0, 12)}`;
  }
  return null;
}
