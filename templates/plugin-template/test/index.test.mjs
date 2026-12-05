import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEMPLATES_ROOT, templatesRoot } from '../src/index.mjs';

test('templates root is an absolute directory', () => {
  assert.equal(TEMPLATES_ROOT, templatesRoot());
  assert.ok(path.isAbsolute(TEMPLATES_ROOT));
  assert.ok(fs.statSync(TEMPLATES_ROOT).isDirectory());
});
