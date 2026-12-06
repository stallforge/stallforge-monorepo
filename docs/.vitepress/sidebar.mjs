import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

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
 * @param {string} docsRoot
 * @returns {string[]}
 */
function listMarkdownFiles(docsRoot) {
  /** @type {string[]} */
  const files = [];
  /**
   * @param {string} dir
   */
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.vitepress') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      files.push(full);
    }
  }
  walk(docsRoot);
  return files;
}

/**
 * @param {string} docsRoot
 * @param {string} filePath
 */
function pageLink(docsRoot, filePath) {
  const rel = relative(docsRoot, filePath).split(sep).join('/');
  const withoutExt = rel.replace(/\.md$/i, '');
  if (withoutExt === 'index') return '/';
  return `/${withoutExt}`;
}

/**
 * Build the VitePress sidebar from page front matter.
 * @param {string} docsRoot
 * @returns {Array<{ text: string, items: Array<{ text: string, link: string }> }>}
 */
export function buildSidebar(docsRoot) {
  /** @type {Map<string, Array<{ text: string, link: string, order: number, title: string }>>} */
  const groups = new Map(SECTION_ORDER.map((section) => [section, []]));

  for (const filePath of listMarkdownFiles(docsRoot)) {
    const rel = relative(docsRoot, filePath).split(sep).join('/');
    if (rel === 'index.md' || rel === 'README.md') continue;
    if (!statSync(filePath).isFile()) continue;

    const text = readFileSync(filePath, 'utf8');
    const matter = parseFrontMatter(text);
    const title = matter.title?.trim();
    const section = matter.section?.trim();
    const orderRaw = matter.order?.trim();
    const order = orderRaw === undefined ? Number.NaN : Number(orderRaw);

    if (!title || !section || !Number.isInteger(order)) {
      throw new Error(`${rel}: front matter needs title, section and an integer order`);
    }
    if (!SECTION_ORDER.includes(section)) {
      throw new Error(`${rel}: section "${section}" is not one of ${SECTION_ORDER.join(', ')}`);
    }

    groups.get(section)?.push({
      text: title,
      link: pageLink(docsRoot, filePath),
      order,
      title,
    });
  }

  /** @type {Array<{ text: string, items: Array<{ text: string, link: string }> }>} */
  const sidebar = [];
  for (const section of SECTION_ORDER) {
    const items = groups.get(section) ?? [];
    if (items.length === 0) continue;
    items.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    sidebar.push({
      text: section,
      items: items.map(({ text, link }) => ({ text, link })),
    });
  }
  return sidebar;
}
