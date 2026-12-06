/** Fixed sidebar section order for the developer docs. */
export const SECTION_ORDER = Object.freeze(['Start', 'Guides', 'Plugins', 'Slots', 'API']);

/**
 * Read a YAML-like front matter block between the first two --- lines.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseFrontMatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * @param {string} _docsRoot
 * @returns {Array<{ text: string, items: Array<{ text: string, link: string }> }>}
 */
export function buildSidebar(_docsRoot) {
  return [];
}
