import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEMPLATES_ROOT, templatesRoot } from '../src/index.mjs';

test('templatesRoot points at an absolute templates directory', () => {
  assert.equal(templatesRoot(), TEMPLATES_ROOT);
  assert.ok(path.isAbsolute(TEMPLATES_ROOT));
  assert.ok(fs.statSync(TEMPLATES_ROOT).isDirectory());
});
