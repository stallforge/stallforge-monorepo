import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkDocs, loadDocsTree } from './docs-check.mjs';

/**
 * @param {string} root
 * @param {string} relative
 * @param {string} body
 */
function write(root, relative, body) {
  const full = join(root, relative);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, body);
}

/**
 * @param {Record<string, string>} pages
 */
function tree(pages) {
  const root = mkdtempSync(join(tmpdir(), 'docs-check-'));
  for (const [relative, body] of Object.entries(pages)) write(root, relative, body);
  return root;
}

const page = (title, section, order, body) =>
  `---\ntitle: ${title}\nsection: ${section}\norder: ${order}\n---\n\n${body}\n`;

test('clean tree with linked pages passes', () => {
  const root = tree({
    'index.md': '---\nlayout: home\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n\nSee [Guide](./guide.md).\n'),
    'guide.md': page('Guide', 'Guides', 1, '# Guide\n'),
  });
  try {
    assert.deepEqual(checkDocs(loadDocsTree(root)), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing front matter key fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[A](./a.md)\n',
    'a.md': '---\ntitle: A\nsection: Start\n---\n\n# A\n',
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => line.includes('a.md') && /order|front matter/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dead file link fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Missing](./missing.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n'),
  });
  try {
    // Link start from index so start is not the only failure mode of interest for orphans
    writeFileSync(join(root, 'index.md'), '---\ntitle: Home\n---\n\n[Start](./start.md)\n[Missing](./missing.md)\n');
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /missing\.md/.test(line) && /link/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('link that leaves the docs folder fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n\n[Out](../secret.md)\n'),
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /start\.md/.test(line) && /leaves|outside|folder/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dead anchor fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n\n[Bad](./guide.md#no-such-heading)\n'),
    'guide.md': page('Guide', 'Guides', 1, '# Guide\n\n## Real heading\n'),
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /no-such-heading/.test(line) && /anchor/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('orphan page fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n'),
    'orphan.md': page('Orphan', 'Guides', 1, '# Orphan\n'),
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /orphan\.md/.test(line) && /orphan/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('self-link only does not count as inbound', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n'),
    'loop.md': page('Loop', 'Guides', 1, '# Loop\n\n[Self](./loop.md)\n'),
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /loop\.md/.test(line) && /orphan/i.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('page containing a requirement-style id fails', () => {
  const root = tree({
    'index.md': '---\ntitle: Home\n---\n\n[Start](./start.md)\n',
    'start.md': page('Start', 'Start', 1, '# Start\n\nSee COR-01 for context.\n'),
  });
  try {
    const failures = checkDocs(loadDocsTree(root));
    assert.ok(failures.some((line) => /start\.md/.test(line) && /COR-01/.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
