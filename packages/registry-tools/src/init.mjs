// Render the registry repository template into a new folder. No network. No private keys.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '#contracts/brand';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import own from '../package.json' with { type: 'json' };

const TEMPLATE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../template');

const PLACEHOLDERS = Object.freeze([
  'org',
  'repo',
  'pages_url',
  'tools_package',
  'tools_bin',
  'tools_version',
  'node_version',
  'display_name',
]);

/** Map a template-relative path to the rendered relative path. */
export function mapTemplatePath(relPath) {
  let out = relPath.replace(/\\/g, '/');
  if (out.startsWith('_github/')) out = `.github/${out.slice('_github/'.length)}`;
  if (out === '_gitignore.tpl') return '.gitignore';
  if (out === 'node-version.tpl') return '.node-version';
  if (!out.endsWith('.tpl')) {
    throw new Error(`template file ${relPath} must end with .tpl`);
  }
  return out.slice(0, -'.tpl'.length);
}

/**
 * Replace `{{name}}` placeholders. Leaves GitHub Actions `${{ ... }}` alone.
 * @param {string} text
 * @param {Record<string, string>} values
 */
export function renderPlaceholders(text, values) {
  return text.replace(/(?<!\$)\{\{([a-z_]+)\}\}/g, (whole, name) => {
    if (!PLACEHOLDERS.includes(name)) {
      throw new Error(`unknown placeholder ${whole}`);
    }
    if (typeof values[name] !== 'string') {
      throw new Error(`no value for placeholder ${whole}`);
    }
    return values[name];
  });
}

function walkTemplateFiles(dir, base = dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`template refuses symlink ${full}`);
    if (st.isDirectory()) {
      out.push(...walkTemplateFiles(full, base));
      continue;
    }
    if (!st.isFile()) continue;
    out.push(path.relative(base, full));
  }
  return out;
}

/**
 * @param {{
 *   out: string,
 *   org: string,
 *   repo?: string,
 *   'tools-version'?: string,
 * }} args
 */
export function buildInitValues(args) {
  const org = args.org;
  const repo = args.repo ?? 'registry';
  if (!org || typeof org !== 'string') {
    throw Object.assign(new Error('init needs --out and --org'), { code: 'ERR_USAGE' });
  }
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(org)) {
    throw Object.assign(new Error(`org "${org}" is not a valid GitHub organization name`), {
      code: 'ERR_USAGE',
    });
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(repo)) {
    throw Object.assign(new Error(`repo "${repo}" is not a valid repository name`), {
      code: 'ERR_USAGE',
    });
  }
  const toolsVersion = args['tools-version'] ?? own.version;
  if (!/^\d+\.\d+\.\d+$/.test(toolsVersion)) {
    throw Object.assign(new Error(`tools version "${toolsVersion}" must be an exact x.y.z version`), {
      code: 'ERR_USAGE',
    });
  }
  const pagesUrl = `https://${org}.github.io/${repo}/`;
  const binName = Object.keys(own.bin ?? {})[0] ?? `${brand.cliName}-registry`;
  return {
    org,
    repo,
    pages_url: pagesUrl,
    tools_package: own.name,
    tools_bin: binName,
    tools_version: toolsVersion,
    node_version: readNodeVersion(),
    display_name: brand.displayName,
  };
}

function readNodeVersion() {
  const candidates = [
    path.resolve(TEMPLATE_ROOT, '../../../.node-version'),
    path.resolve(process.cwd(), '.node-version'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  }
  return '24.15.0';
}

/**
 * @param {Record<string, string | undefined>} args
 * @param {{ out?: (line: string) => void }} [ctx]
 */
export function initRegistry(args, ctx = {}) {
  if (!args.out || !args.org) {
    throw Object.assign(new Error('init needs --out and --org'), { code: 'ERR_USAGE' });
  }
  const outDir = path.resolve(args.out);
  if (fs.existsSync(outDir)) {
    const names = fs.readdirSync(outDir);
    if (names.length > 0) {
      throw new Error(`out folder ${outDir} is not empty; refuse to overwrite`);
    }
  } else {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const values = buildInitValues({
    out: args.out,
    org: args.org,
    repo: args.repo,
    'tools-version': args['tools-version'],
  });
  const files = walkTemplateFiles(TEMPLATE_ROOT);
  if (files.length === 0) throw new Error(`template folder ${TEMPLATE_ROOT} is empty`);

  for (const rel of files) {
    const mapped = mapTemplatePath(rel);
    const text = renderPlaceholders(fs.readFileSync(path.join(TEMPLATE_ROOT, rel), 'utf8'), values);
    const dest = path.join(outDir, mapped);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }

  const lines = [
    `rendered ${files.length} files into ${outDir}`,
    `pages url: ${values.pages_url}`,
    'next: create the public registry repository on GitHub, push this folder as the first commit, enable Pages from Actions, create the registry-signing environment, and follow the owner checklist in the publishing guide',
  ];
  if (values.pages_url === DEFAULT_REGISTRY_URL) {
    lines.push('pages url matches the default registry address');
  }
  const out = lines.join('\n');
  if (ctx.out) ctx.out(out);
  return { code: 0, out, values, files: files.length };
}

export { DEFAULT_REGISTRY_URL, PLACEHOLDERS, TEMPLATE_ROOT };
