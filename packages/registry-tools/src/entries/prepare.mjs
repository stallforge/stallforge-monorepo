// Turn a source pointer version into a bundle folder and an index entry (no reviewed/review).
import fs from 'node:fs';
import path from 'node:path';
import { checkPlugin as defaultCheckPlugin } from '#cli';
import { sha256, writeBundle } from '#cli/bundle';
import { listBundleFiles } from '../gate/files.mjs';
import { defaultRunners } from '../runners.mjs';
import { parsePointer } from './pointer.mjs';

function cutSummary(text) {
  const value = typeof text === 'string' && text.trim() !== '' ? text.trim() : 'plugin';
  return value.length > 90 ? value.slice(0, 90) : value;
}

function paymentOrigins(manifest) {
  const raw = manifest.payment_origins;
  if (!raw || typeof raw !== 'object') return { script: [], frame: [], connect: [] };
  return {
    script: [...(raw.script ?? [])],
    frame: [...(raw.frame ?? [])],
    connect: [...(raw.connect ?? [])],
  };
}

function buildEntry({ manifest, raw, pointer, versionRow, bundleDir, publishedAt }) {
  const files = listBundleFiles(bundleDir)
    .filter((file) => !file.symlink)
    .map((file) => {
      const bytes = fs.readFileSync(path.join(bundleDir, file.path));
      return { path: file.path, sha256: sha256(bytes), bytes: bytes.length };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const bundleFile = files.find((file) => file.path === 'index.mjs');
  const manifestFile = files.find((file) => file.path === 'plugin.json');
  if (!bundleFile || !manifestFile) {
    throw new Error('bundle folder is missing index.mjs or plugin.json');
  }

  return {
    name: manifest.name,
    version: manifest.version,
    summary: cutSummary(raw?.description ?? manifest.name),
    license: manifest.license,
    type: manifest.type,
    sdk: manifest.sdk,
    capabilities: [...(manifest.capabilities ?? [])].sort(),
    network_domains: [...(manifest.network?.domains ?? [])].sort(),
    payment_origins: paymentOrigins(manifest),
    dependencies: [...(manifest.dependencies ?? [])],
    source: {
      repository: pointer.repository,
      tag: versionRow.tag,
      commit: versionRow.commit,
    },
    published_at: publishedAt,
    bundle: { sha256: bundleFile.sha256, bytes: bundleFile.bytes },
    manifest: { sha256: manifestFile.sha256, bytes: manifestFile.bytes },
    files,
  };
}

async function checkoutSource({ repository, commit, dest, runners }) {
  fs.mkdirSync(dest, { recursive: true });
  const init = await runners.git(['init'], { cwd: dest });
  if (init.code !== 0) {
    return { ok: false, message: `git init failed: ${init.stderr || init.stdout}` };
  }
  const fetch = await runners.git(['fetch', '--depth', '1', repository, commit], { cwd: dest });
  if (fetch.code !== 0) {
    return { ok: false, message: `git fetch failed: ${fetch.stderr || fetch.stdout}` };
  }
  const checkout = await runners.git(['checkout', 'FETCH_HEAD'], { cwd: dest });
  if (checkout.code !== 0) {
    return { ok: false, message: `git checkout failed: ${checkout.stderr || checkout.stdout}` };
  }
  return { ok: true };
}

/**
 * @param {{
 *   pointer: any,
 *   version: string,
 *   workDir: string,
 *   runners?: { git: Function, npm: Function },
 *   previousIndex?: any,
 *   now?: Date,
 *   checkPlugin?: Function,
 * }} input
 */
export async function prepareVersion(input) {
  const {
    pointer,
    version,
    workDir,
    runners = defaultRunners,
    previousIndex: _previousIndex = null,
    now = new Date(),
    checkPlugin = defaultCheckPlugin,
  } = input;

  const problems = [];
  const versionRow = pointer.versions.find((row) => row.version === version);
  if (!versionRow) {
    return {
      ok: false,
      sourceDir: null,
      bundleDir: null,
      entry: null,
      problems: [`pointer has no version ${version}`],
    };
  }
  if (versionRow.version !== version) {
    problems.push(`version mismatch`);
  }

  const cloneRoot = path.join(workDir, 'src');
  fs.rmSync(cloneRoot, { recursive: true, force: true });
  const cloned = await checkoutSource({
    repository: pointer.repository,
    commit: versionRow.commit,
    dest: cloneRoot,
    runners,
  });
  if (!cloned.ok) {
    return { ok: false, sourceDir: null, bundleDir: null, entry: null, problems: [cloned.message] };
  }

  let sourceDir = cloneRoot;
  if (versionRow.path) {
    sourceDir = path.resolve(cloneRoot, versionRow.path);
    if (sourceDir !== cloneRoot && !sourceDir.startsWith(cloneRoot + path.sep)) {
      return {
        ok: false,
        sourceDir: null,
        bundleDir: null,
        entry: null,
        problems: [`path ${versionRow.path} leaves the repository`],
      };
    }
    if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
      return {
        ok: false,
        sourceDir: null,
        bundleDir: null,
        entry: null,
        problems: [`path ${versionRow.path} is not a folder in the repository`],
      };
    }
  }

  const result = await checkPlugin(sourceDir, { builds: 2 });
  if (!result.manifest || !result.bundle || result.errors.length > 0) {
    return {
      ok: false,
      sourceDir,
      bundleDir: null,
      entry: null,
      problems: result.errors.length > 0 ? result.errors : ['check failed'],
      checkResult: result,
    };
  }

  if (result.manifest.name !== pointer.name) {
    return {
      ok: false,
      sourceDir,
      bundleDir: null,
      entry: null,
      problems: [`plugin.json name ${result.manifest.name} does not match pointer name ${pointer.name}`],
      checkResult: result,
    };
  }
  if (result.manifest.version !== version) {
    return {
      ok: false,
      sourceDir,
      bundleDir: null,
      entry: null,
      problems: [`plugin.json version ${result.manifest.version} does not match pointer version ${version}`],
      checkResult: result,
    };
  }

  const outRoot = path.join(workDir, 'bundle');
  fs.rmSync(outRoot, { recursive: true, force: true });
  fs.mkdirSync(outRoot, { recursive: true });
  const written = writeBundle({
    outRoot,
    raw: result.raw,
    manifest: result.manifest,
    bundle: result.bundle,
    sourceTag: versionRow.tag,
    sourceDir,
  });

  const entry = buildEntry({
    manifest: result.manifest,
    raw: result.raw,
    pointer,
    versionRow,
    bundleDir: written.dir,
    publishedAt: now.toISOString(),
  });

  return {
    ok: true,
    sourceDir,
    bundleDir: written.dir,
    entry,
    problems,
    checkResult: result,
  };
}

export async function prepareFromPointerFile({
  pointerFile,
  version,
  workDir,
  outDir,
  previousIndex = null,
  runners = defaultRunners,
  now = new Date(),
  checkPlugin = defaultCheckPlugin,
  readFile = (file) => fs.readFileSync(file),
}) {
  const parsed = parsePointer(readFile(pointerFile));
  if (!parsed.ok) {
    return { ok: false, code: 1, out: '', problems: parsed.errors, results: [] };
  }
  const prepared = await prepareVersion({
    pointer: parsed.pointer,
    version,
    workDir,
    runners,
    previousIndex,
    now,
    checkPlugin,
  });
  if (!prepared.ok || !prepared.entry || !prepared.bundleDir) {
    return {
      ok: false,
      code: 1,
      out: (prepared.problems ?? []).join('\n'),
      problems: prepared.problems,
      prepared,
    };
  }

  fs.mkdirSync(outDir, { recursive: true });
  const folderName = path.basename(prepared.bundleDir);
  const destBundle = path.join(outDir, folderName);
  fs.rmSync(destBundle, { recursive: true, force: true });
  fs.cpSync(prepared.bundleDir, destBundle, { recursive: true });
  const entryFile = path.join(outDir, `${folderName}.entry.json`);
  fs.writeFileSync(entryFile, `${JSON.stringify(prepared.entry, null, 2)}\n`);
  return {
    ok: true,
    code: 0,
    out: `prepared ${prepared.entry.name}@${prepared.entry.version}`,
    prepared: { ...prepared, bundleDir: destBundle, entryFile },
  };
}

/**
 * @param {{
 *   entriesDir: string,
 *   workDir: string,
 *   outDir: string,
 *   previousIndex?: any,
 *   runners?: { git: Function, npm: Function },
 *   now?: Date,
 *   checkPlugin?: Function,
 *   readBounded?: (file: string) => Buffer,
 * }} input
 */
export async function prepareAll({
  entriesDir,
  workDir,
  outDir,
  previousIndex = null,
  runners = defaultRunners,
  now = new Date(),
  checkPlugin = defaultCheckPlugin,
  readBounded,
}) {
  const { listJsonFiles, readBoundedFile } = await import('../fs-safe.mjs');
  const files = listJsonFiles(entriesDir, { label: 'entries folder' });
  const lines = [];
  let failed = 0;
  for (const file of files) {
    const raw = readBounded ? readBounded(file) : readBoundedFile(file);
    const parsed = parsePointer(raw);
    if (!parsed.ok || !parsed.pointer) {
      failed += 1;
      lines.push(`${path.basename(file)}: pointer invalid: ${parsed.errors[0]}`);
      continue;
    }
    const pointer = parsed.pointer;
    for (const row of pointer.versions) {
      const versionWork = path.join(workDir, `${pointer.name}-${row.version}`);
      fs.rmSync(versionWork, { recursive: true, force: true });
      fs.mkdirSync(versionWork, { recursive: true });
      const prepared = await prepareVersion({
        pointer,
        version: row.version,
        workDir: versionWork,
        runners,
        previousIndex,
        now,
        checkPlugin,
      });
      if (!prepared.ok || !prepared.entry || !prepared.bundleDir) {
        failed += 1;
        lines.push(`${pointer.name}@${row.version}: failed: ${(prepared.problems ?? ['unknown'])[0]}`);
        continue;
      }
      fs.mkdirSync(outDir, { recursive: true });
      const folderName = path.basename(prepared.bundleDir);
      const destBundle = path.join(outDir, folderName);
      fs.rmSync(destBundle, { recursive: true, force: true });
      fs.cpSync(prepared.bundleDir, destBundle, { recursive: true });
      fs.writeFileSync(path.join(outDir, `${folderName}.entry.json`), `${JSON.stringify(prepared.entry, null, 2)}\n`);
      lines.push(`${pointer.name}@${row.version}: prepared`);
    }
  }
  return { code: failed > 0 ? 1 : 0, out: lines.join('\n'), failed, lines };
}
