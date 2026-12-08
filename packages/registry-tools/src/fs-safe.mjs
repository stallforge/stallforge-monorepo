// Bounded directory reads: no symlink following, count and size caps.
import fs from 'node:fs';
import path from 'node:path';

export const ENTRY_NAME = /^[a-z][a-z0-9-]{0,62}\.json$/;
export const MAX_ENTRY_FILES = 5000;
export const MAX_FILE_BYTES = 1024 * 1024;

export function assertNotSymlink(filePath, label = 'file') {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink()) {
    throw new Error(`${label} ${filePath} is a symbolic link; refusing to follow it`);
  }
  return st;
}

export function readBoundedFile(filePath, { maxBytes = MAX_FILE_BYTES, label = 'file' } = {}) {
  const st = assertNotSymlink(filePath, label);
  if (!st.isFile()) throw new Error(`${label} ${filePath} is not a regular file`);
  if (st.size > maxBytes) {
    throw new Error(`${label} ${filePath} is ${st.size} bytes; the limit is ${maxBytes}`);
  }
  return fs.readFileSync(filePath);
}

export function listJsonFiles(dir, { maxFiles = MAX_ENTRY_FILES, namePattern = ENTRY_NAME, label = 'folder' } = {}) {
  const root = path.resolve(dir);
  assertNotSymlink(root, label);
  if (!fs.statSync(root).isDirectory()) throw new Error(`${label} ${root} is not a directory`);
  const names = fs.readdirSync(root);
  if (names.length > maxFiles) {
    throw new Error(`${label} ${root} has ${names.length} entries; the limit is ${maxFiles}`);
  }
  const files = [];
  for (const name of names.sort()) {
    if (!namePattern.test(name)) {
      throw new Error(`${label} entry ${name} must match ${namePattern}`);
    }
    const full = path.join(root, name);
    const st = assertNotSymlink(full, label);
    if (!st.isFile()) throw new Error(`${label} entry ${name} is not a regular file`);
    files.push(full);
  }
  return files;
}

export function readJsonFiles(dir, options = {}) {
  return listJsonFiles(dir, options).map((file) => {
    const raw = readBoundedFile(file, { maxBytes: options.maxBytes, label: options.label ?? 'file' });
    let value;
    try {
      value = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Error(`file ${file} is not valid JSON`);
    }
    return { file, value };
  });
}
