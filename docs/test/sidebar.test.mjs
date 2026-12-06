import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSidebar, parseFrontMatter } from '../.vitepress/sidebar.mjs';

/** @param {string} root */
function writePage(root, relative, frontMatter, body = '# Page\n') {
  const full = join(root, relative);
  mkdirSync(join(full, '..'), { recursive: true });
  const lines = Object.entries(frontMatter).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(full, `---\n${lines.join('\n')}\n---\n\n${body}`);
}

test('parseFrontMatter reads key value pairs and strips quotes', () => {
  const parsed = parseFrontMatter(`---\ntitle: "Hello"\nsection: Start\norder: 3\n---\n\n# Hello\n`);
  assert.deepEqual(parsed, { title: 'Hello', section: 'Start', order: '3' });
});

test('buildSidebar groups by fixed section order and sorts by order then title', () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-sidebar-'));
  try {
    writePage(root, 'zeta.md', { title: 'Zeta', section: 'Start', order: 2 });
    writePage(root, 'alpha.md', { title: 'Alpha', section: 'Start', order: 2 });
    writePage(root, 'guide.md', { title: 'Guide one', section: 'Guides', order: 1 });
    writePage(root, 'plugin.md', { title: 'Plugin', section: 'Plugins', order: 1 });
    writePage(root, 'index.md', { title: 'Home' }, '# Home\n');
    const sidebar = buildSidebar(root);
    assert.deepEqual(
      sidebar.map((group) => group.text),
      ['Start', 'Guides', 'Plugins'],
    );
    assert.deepEqual(
      sidebar[0].items.map((item) => item.text),
      ['Alpha', 'Zeta'],
    );
    assert.equal(sidebar[0].items[0].link, '/alpha');
    assert.equal(sidebar[1].items[0].link, '/guide');
    assert.equal(sidebar[2].items[0].link, '/plugin');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildSidebar throws when a required front matter key is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-sidebar-miss-'));
  try {
    writePage(root, 'broken.md', { title: 'Broken', section: 'Start' });
    assert.throws(() => buildSidebar(root), /broken\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildSidebar throws when section is outside the fixed list', () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-sidebar-bad-'));
  try {
    writePage(root, 'bad-section.md', { title: 'Bad', section: 'Concepts', order: 1 });
    assert.throws(() => buildSidebar(root), /bad-section\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
