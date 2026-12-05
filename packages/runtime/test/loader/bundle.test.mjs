import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SDK_VERSION } from '#sdk';
import { checkSdkRange, readBundle, readManifest, scanBundle } from '../../src/loader/bundle.mjs';
import { LoadRefusal, REASONS } from '../../src/loader/result.mjs';
import { makeParts } from './helpers.mjs';

describe('folder checks before any plugin code runs', () => {
  let parts;
  beforeEach(async () => {
    parts = await makeParts();
  });
  afterEach(async () => {
    await parts.close();
  });

  const entryOf = (name, written) => ({ name, dir: written.dir, trust: 'reviewed' });
  const inspect = (name, written) => {
    const entry = entryOf(name, written);
    const { manifest, manifestBytes } = readManifest(entry);
    checkSdkRange(entry, manifest, SDK_VERSION);
    const bundle = readBundle(entry, manifest, manifestBytes);
    return { manifest, bundle, scanned: scanBundle(entry, manifest, bundle.source) };
  };
  const refusal = (work) => {
    try {
      work();
    } catch (error) {
      assert.ok(error instanceof LoadRefusal, `expected a LoadRefusal, got ${error}`);
      assert.ok(REASONS.includes(error.reason), `${error.reason} is not a listed reason`);
      return error;
    }
    return assert.fail('expected a refusal');
  };
  const install = (name, options = {}) => parts.install(name, { listed: false, approve: false, ...options });

  it('accepts the content-hash layout and the build-folder layout', async () => {
    for (const hashed of [true, false]) {
      const name = hashed ? 'hashed' : 'indexed';
      const written = await install(name, { hashed });
      const { bundle } = inspect(name, written);
      assert.equal(bundle.sha256, written.sha);
      assert.equal(path.basename(bundle.file), hashed ? `${written.sha}.mjs` : 'index.mjs');
    }
  });

  it('refuses a changed bundle and never imports it', async () => {
    const written = await install('tamper');
    fs.appendFileSync(path.join(written.dir, `${written.sha}.mjs`), '\n// changed');
    const error = refusal(() => inspect('tamper', written));
    assert.deepEqual([error.reason, error.code], ['bundle_hash_mismatch', 'precondition_failed']);
    assert.match(error.message, /^plugin tamper:/);
    assert.equal(globalThis['probe:tamper'], undefined);
  });

  it('refuses a registry entry that disagrees with the manifest or with plugin.json', async () => {
    const written = await install('liar');
    const file = path.join(written.dir, 'registry-entry.json');
    const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...reg, capabilities: ['data:own'] }));
    assert.equal(refusal(() => inspect('liar', written)).reason, 'entry_mismatch');
    fs.writeFileSync(file, JSON.stringify(reg));
    fs.appendFileSync(path.join(written.dir, 'plugin.json'), ' ');
    assert.equal(refusal(() => inspect('liar', written)).reason, 'entry_mismatch');
  });

  it('refuses a missing bundle and a missing registry entry', async () => {
    const written = await install('hollow');
    fs.rmSync(path.join(written.dir, `${written.sha}.mjs`));
    assert.equal(refusal(() => inspect('hollow', written)).reason, 'bundle_missing');
    fs.rmSync(path.join(written.dir, 'registry-entry.json'));
    assert.equal(refusal(() => inspect('hollow', written)).reason, 'bundle_missing');
  });

  it('refuses an SDK range the running SDK does not meet, with the closed-list code', async () => {
    const written = await install('old-sdk', { manifest: { sdk: '^99.0.0' } });
    const error = refusal(() => inspect('old-sdk', written));
    assert.deepEqual([error.code, error.reason], ['sdk_range_not_supported', 'sdk_range']);
  });

  it('refuses an invalid manifest and a name that the list and the manifest do not share', async () => {
    const written = await install('broken');
    fs.writeFileSync(path.join(written.dir, 'plugin.json'), '{"name":"broken"}');
    const invalid = refusal(() => inspect('broken', written));
    assert.deepEqual([invalid.code, invalid.reason], ['manifest_invalid', 'manifest_invalid']);
    const other = await install('other');
    assert.equal(refusal(() => inspect('listed-as-this', other)).reason, 'name_mismatch');
  });

  it('refuses a forbidden import and an undeclared capability with the findings named', async () => {
    const importer = await install('importer', {
      source: "import fs from 'node:fs';\nexport default { activate() { return fs; } };\n",
    });
    const imported = refusal(() => inspect('importer', importer));
    assert.deepEqual([imported.reason, imported.code], ['scan_failed', 'precondition_failed']);
    assert.ok(imported.details.findings.length > 0);
    const caller = await install('caller', {
      source:
        "export default { async activate(ctx) { await ctx.sdk.network.fetch({ url: 'https://example.invalid/' }); } };\n",
    });
    const called = refusal(() => inspect('caller', caller));
    assert.ok(called.details.findings.some((finding) => finding.rule === 'undeclared-capability'));
  });

  it('returns a warning for a declared but unused capability without refusing', async () => {
    const written = await install('idle', { manifest: { capabilities: ['events:emit'] } });
    const { scanned } = inspect('idle', written);
    assert.ok(scanned.warnings.length > 0);
  });
});
