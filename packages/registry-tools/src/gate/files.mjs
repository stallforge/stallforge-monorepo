// Bundle folder file policy using the shared contracts rules.
import fs from 'node:fs';
import path from 'node:path';
import { checkFilePath, FILE_RULES, LIMITS } from '#contracts/src/registry/index-format.mjs';
import { fail, pass } from './license.mjs';

function walkFiles(root) {
  /** @type {{ path: string, symlink: boolean, bytes: number }[]} */
  const out = [];
  /** @type {string[]} */
  const stack = [''];
  while (stack.length > 0) {
    const rel = /** @type {string} */ (stack.pop());
    const full = rel ? path.join(root, rel) : root;
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      out.push({ path: rel || '.', symlink: true, bytes: 0 });
      continue;
    }
    if (st.isDirectory()) {
      let names;
      try {
        names = fs.readdirSync(full);
      } catch {
        continue;
      }
      for (const name of names) {
        const child = rel ? `${rel}/${name}` : name;
        stack.push(child);
      }
      continue;
    }
    if (st.isFile()) {
      out.push({ path: rel.replace(/\\/g, '/'), symlink: false, bytes: st.size });
    }
  }
  return out;
}

export function listBundleFiles(bundleDir) {
  return walkFiles(path.resolve(bundleDir));
}

/** @param {{ bundleDir: string, limits?: typeof LIMITS, rules?: typeof FILE_RULES }} input */
export function checkFilePolicy({ bundleDir, limits = LIMITS, rules = FILE_RULES }) {
  const files = listBundleFiles(bundleDir);
  const linked = files.find((file) => file.symlink);
  if (linked) {
    return fail('file-policy', `symlink ${linked.path} is not allowed in the bundle folder`);
  }
  if (files.length > (rules.maxFiles ?? limits.maxFiles)) {
    return fail('file-policy', `bundle has ${files.length} files; the limit is ${rules.maxFiles ?? limits.maxFiles}`);
  }
  let total = 0;
  for (const file of files) {
    if (!checkFilePath(file.path)) {
      return fail('file-policy', `path ${file.path} is not allowed by the file rules`);
    }
    if (file.bytes > (rules.maxFileBytes ?? limits.maxFileBytes)) {
      return fail(
        'file-policy',
        `file ${file.path} is ${file.bytes} bytes; the limit is ${rules.maxFileBytes ?? limits.maxFileBytes}`,
      );
    }
    total += file.bytes;
  }
  if (total > (rules.maxTotalBytes ?? limits.maxTotalBytes)) {
    return fail(
      'file-policy',
      `bundle total is ${total} bytes; the limit is ${rules.maxTotalBytes ?? limits.maxTotalBytes}`,
    );
  }
  return pass('file-policy', `${files.length} files within the file rules`);
}
