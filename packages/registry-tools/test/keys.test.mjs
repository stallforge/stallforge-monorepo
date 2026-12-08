import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { generateKeyFiles, insideGitTree, keysGenerate } from '../src/keys.mjs';
import { rmTree, tempDir } from './helpers.mjs';

test('insideGitTree is true under a folder that holds .git', () => {
  const root = tempDir();
  try {
    fs.mkdirSync(path.join(root, '.git'));
    const nested = path.join(root, 'keys');
    fs.mkdirSync(nested);
    assert.equal(insideGitTree(nested), true);
  } finally {
    rmTree(root);
  }
});

test('keys generate refuses an output folder inside a git work tree', () => {
  const root = tempDir();
  try {
    fs.mkdirSync(path.join(root, '.git'));
    const out = path.join(root, 'out');
    assert.throws(() => generateKeyFiles({ out, id: 'root-a' }), /git work tree/);
  } finally {
    rmTree(root);
  }
});

test('keys generate refuses a non-empty folder', () => {
  const root = tempDir();
  try {
    fs.writeFileSync(path.join(root, 'already.txt'), 'x\n');
    assert.throws(() => generateKeyFiles({ out: root, id: 'root-a' }), /empty/);
  } finally {
    rmTree(root);
  }
});

test('keys generate writes private key mode 0600 and never prints PEM', () => {
  const root = tempDir();
  try {
    const result = keysGenerate({ out: root, id: 'root-a' });
    assert.equal(result.code, 0);
    assert.match(result.out, /public_key /);
    assert.match(result.out, /fingerprint /);
    assert.doesNotMatch(result.out, /PRIVATE KEY/);
    const st = fs.statSync(path.join(root, 'root-a.private.pem'));
    assert.equal(st.mode & 0o777, 0o600);
    const publicText = fs.readFileSync(path.join(root, 'root-a.public.txt'), 'utf8').trim();
    assert.ok(publicText.length > 0);
    assert.ok(result.out.includes(publicText));
  } finally {
    rmTree(root);
  }
});
