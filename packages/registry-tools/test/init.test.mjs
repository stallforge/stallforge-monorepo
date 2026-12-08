import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brand, brandLiterals } from '#contracts/brand';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import own from '../package.json' with { type: 'json' };
import { buildInitValues, initRegistry, mapTemplatePath, renderPlaceholders, TEMPLATE_ROOT } from '../src/init.mjs';
import { run } from '../src/main.mjs';
import { rmTree, tempDir } from './helpers.mjs';

test('mapTemplatePath renames underscore prefixes and drops .tpl', () => {
  assert.equal(mapTemplatePath('_github/workflows/gate.yml.tpl'), '.github/workflows/gate.yml');
  assert.equal(mapTemplatePath('_gitignore.tpl'), '.gitignore');
  assert.equal(mapTemplatePath('node-version.tpl'), '.node-version');
  assert.equal(mapTemplatePath('README.md.tpl'), 'README.md');
  assert.throws(() => mapTemplatePath('bare.txt'), /\.tpl/);
});

test('renderPlaceholders fills known values and leaves Actions expressions', () => {
  const ghRef = '${' + '{{ github.ref }}';
  const text = `url={{pages_url}} bin={{tools_bin}} ref=${ghRef}`;
  const out = renderPlaceholders(text, {
    org: 'acme',
    repo: 'registry',
    pages_url: 'https://acme.github.io/registry/',
    tools_package: '@acme/tools',
    tools_bin: 'acme-registry',
    tools_version: '0.1.0',
    node_version: '26.13.0',
    display_name: 'Acme',
  });
  assert.equal(out, `url=https://acme.github.io/registry/ bin=acme-registry ref=${ghRef}`);
  assert.throws(() => renderPlaceholders('{{unknown}}', {}), /unknown placeholder/);
});

test('init refuses a non-empty out folder', () => {
  const root = tempDir('init-nonempty-');
  try {
    fs.writeFileSync(path.join(root, 'keep.txt'), 'x\n');
    assert.throws(() => initRegistry({ out: root, org: 'acme' }), /not empty/);
  } finally {
    rmTree(root);
  }
});

test('init renders the tree with exact tools pin and no private key material', () => {
  const root = tempDir('init-render-');
  try {
    const result = initRegistry({ out: root, org: 'acme', repo: 'registry', 'tools-version': '0.1.0' });
    assert.equal(result.code, 0);
    assert.ok(fs.existsSync(path.join(root, '.github/workflows/gate.yml')));
    assert.ok(fs.existsSync(path.join(root, '.github/workflows/publish.yml')));
    assert.ok(fs.existsSync(path.join(root, '.gitignore')));
    assert.ok(fs.existsSync(path.join(root, '.node-version')));
    assert.ok(fs.existsSync(path.join(root, 'CODEOWNERS')));
    assert.ok(fs.existsSync(path.join(root, 'CONTRIBUTING.md')));
    assert.ok(fs.existsSync(path.join(root, 'package.json')));

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies[own.name], '0.1.0');
    assert.equal(String(pkg.dependencies[own.name]).includes('^'), false);
    assert.equal(String(pkg.dependencies[own.name]).includes('~'), false);

    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (fs.statSync(full).isDirectory()) walk(full);
        else {
          assert.equal(name.endsWith('.pem'), false, full);
          assert.equal(name.endsWith('.key'), false, full);
          const text = fs.readFileSync(full, 'utf8');
          assert.equal(/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(text), false, full);
        }
      }
    };
    walk(root);
  } finally {
    rmTree(root);
  }
});

test('default org and repo yield the default registry pages url', () => {
  const values = buildInitValues({ org: brand.slug, repo: 'registry' });
  assert.equal(values.pages_url, DEFAULT_REGISTRY_URL);
  const root = tempDir('init-default-url-');
  try {
    const result = initRegistry({ out: root, org: brand.slug, repo: 'registry' });
    assert.match(result.out, /matches the default registry address/);
    assert.match(
      fs.readFileSync(path.join(root, 'README.md'), 'utf8'),
      new RegExp(DEFAULT_REGISTRY_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
  } finally {
    rmTree(root);
  }
});

test('no template source carries a brand literal', () => {
  const literals = brandLiterals();
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      assert.ok(full.endsWith('.tpl'), `template file must end with .tpl: ${full}`);
      const text = fs.readFileSync(full, 'utf8').toLowerCase();
      for (const lit of literals) {
        assert.equal(text.includes(lit), false, `${full} contains brand literal ${lit}`);
      }
    }
  };
  walk(TEMPLATE_ROOT);
});

test('CLI init command renders through run()', async () => {
  const root = tempDir('init-cli-');
  try {
    const result = await run(['init', '--out', root, '--org', 'acme'], { capture: true });
    assert.equal(result.code, 0, result.err);
    assert.ok(fs.existsSync(path.join(root, 'package.json')));
  } finally {
    rmTree(root);
  }
});
