import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseFrontMatter, SECTION_ORDER } from '../../docs/.vitepress/sidebar.mjs';
import { PLAN_ID_PATTERNS } from '../no-plan-ids.mjs';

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
      if (entry.isFile() && entry.name.endsWith('.md')) files.push(full);
    }
  }
  walk(docsRoot);
  return files;
}

/**
 * @param {string} docsRoot
 * @returns {Array<{ path: string, text: string }>}
 */
export function loadDocsTree(docsRoot) {
  return listMarkdownFiles(docsRoot).map((filePath) => ({
    path: relative(docsRoot, filePath).split(sep).join('/'),
    text: readFileSync(filePath, 'utf8'),
  }));
}

/**
 * @param {string} heading
 */
export function headingSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-');
}

/**
 * @param {string} text
 * @returns {Set<string>}
 */
function headingSlugs(text) {
  /** @type {Set<string>} */
  const slugs = new Set();
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    slugs.add(headingSlug(match[1]));
  }
  return slugs;
}

/**
 * @param {string} text
 * @returns {Array<{ href: string }>}
 */
function markdownLinks(text) {
  /** @type {Array<{ href: string }>} */
  const links = [];
  const withoutCode = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  for (const match of withoutCode.matchAll(/!\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    links.push({ href: match[1] });
  }
  for (const match of withoutCode.matchAll(/\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    links.push({ href: match[1] });
  }
  return links;
}

/**
 * @param {string} href
 */
function isExternal(href) {
  return /^(https?:|mailto:|tel:)/i.test(href);
}

/**
 * @param {string} docsRoot
 * @param {string} fromPath
 * @param {string} href
 * @param {Set<string>} pageSet
 */
function resolveLocalTarget(docsRoot, fromPath, href, pageSet) {
  const hashIndex = href.indexOf('#');
  const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const anchor = hashIndex >= 0 ? href.slice(hashIndex + 1) : '';
  if (!pathPart) {
    return { kind: 'same', anchor, targetPath: fromPath };
  }

  const docsResolved = resolve(docsRoot);
  const fromDir = dirname(join(docsRoot, fromPath));
  const resolved = resolve(fromDir, pathPart);
  if (resolved !== docsResolved && !resolved.startsWith(`${docsResolved}${sep}`)) {
    return { kind: 'outside', anchor, targetPath: relative(docsRoot, resolved).split(sep).join('/') };
  }

  const rel = relative(docsRoot, resolved).split(sep).join('/');
  /** @type {string[]} */
  const candidates = [];
  if (pathPart.endsWith('.md')) {
    candidates.push(rel);
  } else if (pathPart.endsWith('/')) {
    candidates.push(`${rel.replace(/\/$/, '')}/index.md`);
  } else {
    candidates.push(`${rel}.md`, `${rel}/index.md`);
  }

  for (const candidate of candidates) {
    if (pageSet.has(candidate)) return { kind: 'page', anchor, targetPath: candidate };
    try {
      if (statSync(join(docsRoot, candidate)).isFile()) {
        return { kind: 'page', anchor, targetPath: candidate };
      }
    } catch {
      // continue
    }
  }
  return { kind: 'missing', anchor, targetPath: rel || pathPart };
}

/**
 * @param {Array<{ path: string, text: string }>} pages
 * @param {{ docsRoot: string }} options
 * @returns {string[]}
 */
export function checkDocs(pages, options) {
  const docsRoot = options.docsRoot;
  /** @type {string[]} */
  const failures = [];
  const pageSet = new Set(pages.map((page) => page.path));
  const byPath = new Map(pages.map((page) => [page.path, page]));
  /** @type {Map<string, Set<string>>} */
  const inbound = new Map(pages.map((page) => [page.path, new Set()]));

  for (const page of pages) {
    if (page.path === 'README.md') continue;

    const matter = parseFrontMatter(page.text);
    const isIndex = page.path === 'index.md';
    if (!matter.title?.trim()) {
      failures.push(`${page.path}: front matter needs title`);
    }
    if (!isIndex) {
      const section = matter.section?.trim();
      const orderRaw = matter.order?.trim();
      const order = orderRaw === undefined ? Number.NaN : Number(orderRaw);
      if (!section || !Number.isInteger(order)) {
        failures.push(`${page.path}: front matter needs section and an integer order`);
      } else if (!SECTION_ORDER.includes(section)) {
        failures.push(`${page.path}: section "${section}" is not allowed`);
      }
    }

    for (const pattern of PLAN_ID_PATTERNS) {
      const match = pattern.exec(page.text);
      if (match) {
        failures.push(`${page.path}: plan or requirement id "${match[0]}"`);
        break;
      }
    }

    for (const { href } of markdownLinks(page.text)) {
      if (isExternal(href)) continue;
      const target = resolveLocalTarget(docsRoot, page.path, href, pageSet);
      if (target.kind === 'outside') {
        failures.push(`${page.path}: link leaves the docs folder (${href})`);
        continue;
      }
      if (target.kind === 'missing') {
        failures.push(`${page.path}: dead link (${href})`);
        continue;
      }
      if (target.targetPath !== page.path) {
        inbound.get(target.targetPath)?.add(page.path);
      }
      if (target.anchor) {
        const targetPage = byPath.get(target.targetPath);
        if (!targetPage) {
          failures.push(`${page.path}: dead link (${href})`);
          continue;
        }
        const slugs = headingSlugs(targetPage.text);
        if (!slugs.has(headingSlug(target.anchor)) && !slugs.has(target.anchor.toLowerCase())) {
          failures.push(`${page.path}: dead anchor (${href})`);
        }
      }
    }
  }

  for (const page of pages) {
    if (page.path === 'README.md' || page.path === 'index.md') continue;
    if ((inbound.get(page.path)?.size ?? 0) === 0) {
      failures.push(`${page.path}: orphan page`);
    }
  }

  return failures;
}
