import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BUNDLER_PIN } from '../src/lib/build.mjs';
import { BUNDLE_FILES, manifestText, sha256, verifyBundle } from '../src/lib/bundle.mjs';
import { rebuildProblem } from '../src/lib/check.mjs';
import { edit, sandbox, scaffold } from './helpers.mjs';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('publish writes the bundle folder with hashes that match the files', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pub-demo');
    assert.equal(await box.cli(['publish', project, '--source-tag', 'v0.1.0']), 0, box.text());
    const dist = path.join(project, 'dist', 'pub-demo-0.1.0');
    assert.deepEqual(fs.readdirSync(dist).sort(), ['index.mjs', 'plugin.json', 'registry-entry.json']);
    const entry = readJson(path.join(dist, BUNDLE_FILES.entry));
    const bundle = fs.readFileSync(path.join(dist, BUNDLE_FILES.bundle));
    const manifestBytes = fs.readFileSync(path.join(dist, BUNDLE_FILES.manifest));
    assert.deepEqual(Object.keys(entry), [
      'format',
      'name',
      'version',
      'type',
      'license',
      'sdk',
      'capabilities',
      'network_domains',
      'slots',
      'bundle',
      'manifest',
      'toolchain',
      'source_tag',
    ]);
    assert.equal(entry.format, 1);
    assert.equal(entry.name, 'pub-demo');
    assert.deepEqual(entry.capabilities, ['events:emit']);
    assert.deepEqual(entry.network_domains, []);
    assert.deepEqual(entry.slots, []);
    assert.deepEqual(entry.bundle, { file: 'index.mjs', sha256: sha256(bundle), bytes: bundle.length });
    assert.deepEqual(entry.manifest, {
      file: 'plugin.json',
      sha256: sha256(manifestBytes),
      bytes: manifestBytes.length,
    });
    assert.match(entry.bundle.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(entry.toolchain, { bundler: 'rolldown', version: BUNDLER_PIN, format: 'esm', minify: true });
    assert.equal(entry.source_tag, 'v0.1.0');
    assert.equal(readJson(path.join(dist, BUNDLE_FILES.manifest)).entry, 'index.mjs');
    assert.equal(manifestBytes.toString('utf8'), manifestText(readJson(path.join(project, 'plugin.json'))));
    assert.ok(!bundle.toString('utf8').includes(project), 'the bundle must not carry the build folder');
    assert.equal(verifyBundle(dist).ok, true);
  } finally {
    box.dispose();
  }
});

test('the same source gives the same bundle bytes in a different folder, and again on a second run', async () => {
  const one = sandbox();
  const two = sandbox();
  try {
    const first = await scaffold(one, 'twin-a');
    const second = await scaffold(two, 'twin-bb-with-a-longer-name');
    assert.equal(await one.cli(['publish', first]), 0, one.text());
    assert.equal(await two.cli(['publish', second, '--out', path.join(two.root, 'elsewhere')]), 0, two.text());
    const a = fs.readFileSync(path.join(first, 'dist', 'twin-a-0.1.0', 'index.mjs'));
    const b = fs.readFileSync(path.join(two.root, 'elsewhere', 'twin-bb-with-a-longer-name-0.1.0', 'index.mjs'));
    assert.equal(sha256(a), sha256(b));
    assert.equal(await one.cli(['publish', first]), 0);
    assert.equal(sha256(fs.readFileSync(path.join(first, 'dist', 'twin-a-0.1.0', 'index.mjs'))), sha256(a));
  } finally {
    one.dispose();
    two.dispose();
  }
});

test('a changed bundle byte, a changed manifest byte and a disagreeing entry are all caught', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'tamper-demo');
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'tamper-demo-0.1.0');
    assert.equal(await box.cli(['validate', dist]), 0, box.text());
    box.clear();
    const bundleFile = path.join(dist, 'index.mjs');
    const original = fs.readFileSync(bundleFile);
    fs.writeFileSync(bundleFile, Buffer.concat([original, Buffer.from('\n')]));
    assert.equal(await box.cli(['validate', dist]), 1);
    assert.match(box.text(), /tamper-demo: index\.mjs: sha256 .* does not match the registry entry/);
    fs.writeFileSync(bundleFile, original);
    box.clear();
    const manifestFile = path.join(dist, 'plugin.json');
    const manifest = fs.readFileSync(manifestFile, 'utf8');
    fs.writeFileSync(manifestFile, manifest.replace('"events:emit"', '"events:emit", "settings:read"'));
    const verified = verifyBundle(dist);
    assert.equal(verified.ok, false);
    assert.ok(verified.problems.some((problem) => /plugin\.json: sha256 .* does not match/.test(problem)));
    assert.ok(verified.problems.some((problem) => /capabilities differ/.test(problem)));
    fs.writeFileSync(manifestFile, manifest);
    fs.rmSync(path.join(dist, 'registry-entry.json'));
    assert.ok(verifyBundle(dist).problems.some((problem) => /registry-entry\.json is missing/.test(problem)));
  } finally {
    box.dispose();
  }
});

test('publish writes nothing when the plugin is not valid', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'stop-demo');
    edit(project, 'plugin.json', (text) => text.replace(/"sdk": "[^"]+"/, '"sdk": "^9.0.0"'));
    assert.equal(await box.cli(['publish', project]), 1);
    assert.match(box.text(), /stop-demo: publish stopped, nothing was written/);
    assert.ok(!fs.existsSync(path.join(project, 'dist')));
  } finally {
    box.dispose();
  }
});

test('two builds that differ are reported with both hashes', () => {
  assert.equal(rebuildProblem('x', ['a', 'a']), null);
  assert.match(rebuildProblem('x', ['a', 'b']), /^x: rebuild differs: clean builds gave a and b/);
});

test('publish refuses a source tag that is not a plain tag', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'tag-demo');
    assert.equal(await box.cli(['publish', project, '--source-tag', 'bad tag;rm']), 2);
    assert.ok(!fs.existsSync(path.join(project, 'dist')));
  } finally {
    box.dispose();
  }
});

test('publish copies public_fields allow-list files into the bundle', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'fields-demo');
    fs.writeFileSync(
      path.join(project, 'public-fields.json'),
      `${JSON.stringify({ allow: ['id', 'title'] }, null, 2)}\n`,
    );
    edit(project, 'plugin.json', (text) => {
      const manifest = JSON.parse(text);
      manifest.routes = [
        {
          method: 'GET',
          path: '/store/items',
          handler: 'listItems',
          policy: 'publishable',
          public_fields: 'public-fields.json',
        },
      ];
      manifest.policies = [{ resource: 'demo', operations: ['read'] }];
      return `${JSON.stringify(manifest, null, 2)}\n`;
    });
    edit(
      project,
      'src/index.ts',
      () => `export const handlers = {
  async listItems() {
    return { status: 200, body: { id: '1', title: 'Hat', secret: 'no' } };
  },
};
export default { async activate() {}, async dispose() {} };
`,
    );
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'fields-demo-0.1.0');
    assert.ok(fs.existsSync(path.join(dist, 'public-fields.json')));
    assert.deepEqual(readJson(path.join(dist, 'public-fields.json')), { allow: ['id', 'title'] });
    assert.equal(verifyBundle(dist).ok, true);
  } finally {
    box.dispose();
  }
});
