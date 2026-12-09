import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const FS_WRITERS = [
  'writeFile',
  'writeFileSync',
  'appendFile',
  'appendFileSync',
  'mkdir',
  'mkdirSync',
  'rename',
  'renameSync',
  'copyFile',
  'copyFileSync',
  'cp',
  'cpSync',
  'createWriteStream',
  'rm',
  'rmSync',
  'unlink',
  'unlinkSync',
];
const FSP_WRITERS = ['writeFile', 'appendFile', 'mkdir', 'rename', 'copyFile', 'cp', 'rm', 'unlink'];
const CHILD_STARTERS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

function underAny(value, roots) {
  if (typeof value !== 'string' && !(value instanceof URL)) return false;
  const resolved = path.resolve(value instanceof URL ? value.pathname : value);
  return roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

function patch(target, names, wrap, restores) {
  for (const name of names) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = wrap(name, original);
    restores.push(() => {
      target[name] = original;
    });
  }
}

export function createWriteProbe({ roots }) {
  const resolvedRoots = roots.map((root) => path.resolve(root));
  const restores = [];
  let calls = 0;
  let active = false;

  const wrap = (_name, original) =>
    function probed(...args) {
      if (active && args.slice(0, 2).some((arg) => underAny(arg, resolvedRoots))) calls += 1;
      return original.apply(this, args);
    };

  return {
    start() {
      if (active) return;
      active = true;
      patch(fs, FS_WRITERS, wrap, restores);
      patch(fsp, FSP_WRITERS, wrap, restores);
      syncBuiltinESMExports();
    },
    stop() {
      active = false;
      while (restores.length) restores.pop()();
      syncBuiltinESMExports();
    },
    count: () => calls,
    reset() {
      calls = 0;
    },
  };
}

export function createChildProbe() {
  const restores = [];
  let calls = 0;
  const wrap = (_name, original) =>
    function probed(...args) {
      calls += 1;
      return original.apply(this, args);
    };
  return {
    start() {
      patch(childProcess, CHILD_STARTERS, wrap, restores);
      syncBuiltinESMExports();
    },
    stop() {
      while (restores.length) restores.pop()();
      syncBuiltinESMExports();
    },
    count: () => calls,
    reset() {
      calls = 0;
    },
  };
}
