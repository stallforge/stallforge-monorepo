import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brand } from '#contracts/brand';
import { SDK_PACKAGE } from '../src/lib/names.mjs';
import { packageInfo } from '../src/lib/package-info.mjs';
import { run } from '../src/main.mjs';

export function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'author-'));
  const lines = { out: [], err: [] };
  const context = (cwd) => ({ cwd, out: (line) => lines.out.push(line), err: (line) => lines.err.push(line) });
  return {
    root,
    lines,
    cli: (argv, cwd = root) => run(argv, context(cwd)),
    context,
    text: () => [...lines.out, ...lines.err].join('\n'),
    clear() {
      lines.out.length = 0;
      lines.err.length = 0;
    },
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

// Stands in for the author's package install: links the real SDK package where the project would find it.
export function linkSdk(project) {
  const target = path.join(project, 'node_modules', brand.packageScope, 'plugin-sdk');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(packageInfo(SDK_PACKAGE).root, target, 'dir');
}

export async function scaffold(box, name, args = []) {
  const code = await box.cli(['create', name, ...args]);
  if (code !== 0) throw new Error(`create failed with ${code}: ${box.text()}`);
  const project = path.join(box.root, name);
  linkSdk(project);
  return project;
}

export const listFiles = (dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .map(String)
    .filter((rel) => fs.statSync(path.join(dir, rel)).isFile() && !rel.startsWith('node_modules'));
export const edit = (project, file, change) => {
  const target = path.join(project, file);
  fs.writeFileSync(target, change(fs.readFileSync(target, 'utf8')));
};

export async function waitFor(check, label, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// Deliberately bad plugins, each a small change to a fresh example plugin named bad-demo.
export const BAD_PLUGINS = [
  {
    id: 'forbidden import',
    file: 'src/index.ts',
    change: (t) => `import fs from 'node:fs';\nexport const leak = () => fs.readFileSync('x', 'utf8');\n${t}`,
    expect: [/forbidden-import/, /node:fs/],
  },
  {
    id: 'bare specifier',
    file: 'src/index.ts',
    change: (t) => `import pad from 'left-pad';\nexport const padded = () => pad('x', 3);\n${t}`,
    expect: [/left-pad/, /bare-specifier|build failed/],
  },
  {
    id: 'runtime sdk import',
    file: 'src/index.ts',
    change: (t) => `import { assertPlain } from '${SDK_PACKAGE}';\nexport const check = () => assertPlain({});\n${t}`,
    expect: [/sdk-runtime-import/, /import type/],
  },
  { id: 'eval', file: 'src/index.ts', change: (t) => `${t}\nexport const run = () => eval('1');\n`, expect: [/eval/] },
  {
    id: 'undeclared capability',
    file: 'src/index.ts',
    change: (t) => `${t}\nexport const extra = async (_input: unknown, ctx: any) => ctx.sdk.settings.get('mode');\n`,
    expect: [/undeclared-capability/, /settings:read/],
  },
  {
    id: 'unsupported sdk range',
    file: 'plugin.json',
    change: (t) => t.replace(/"sdk": "[^"]+"/, '"sdk": "^9.0.0"'),
    expect: [/sdk/, /\^9\.0\.0/],
  },
  {
    id: 'unknown manifest field',
    file: 'plugin.json',
    change: (t) => t.replace('"manifest_version": 0,', '"manifest_version": 0,\n  "x-extra": 1,'),
    expect: [/x-extra/],
  },
  { id: 'malformed manifest', file: 'plugin.json', change: () => 'not json', expect: [/not valid JSON/] },
  { id: 'missing entry file', remove: 'src/index.ts', expect: [/entry/, /does not exist/] },
];

export function applyBad(project, row) {
  if (row.remove) fs.rmSync(path.join(project, row.remove));
  else edit(project, row.file, row.change);
}
