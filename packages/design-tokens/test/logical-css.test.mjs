import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scan } from '../tools/check-logical-css.mjs';

const CSS_SEED = `
margin-left: 1px;
margin-right: 1px;
padding-left: 1px;
padding-right: 1px;
left: 1px;
right: 1px;
border-left: 1px solid;
border-right: 1px solid;
text-align: left;
float: right;
`;

const TSX_SEED = `
<div className="ml-2 mr-2 pl-2 pr-2 left-0 right-0 text-left text-right rounded-l rounded-r border-l border-r" />
`;

test('scan reports every forbidden css property and class', () => {
  const findings = scan([
    { path: 'seed.css', text: CSS_SEED },
    { path: 'seed.tsx', text: TSX_SEED },
  ]);
  const rules = findings.map((f) => f.rule).sort();
  assert.deepEqual(rules, [
    'border-l',
    'border-left',
    'border-r',
    'border-right',
    'float',
    'left',
    'left-',
    'margin-left',
    'margin-right',
    'ml-',
    'mr-',
    'padding-left',
    'padding-right',
    'pl-',
    'pr-',
    'right',
    'right-',
    'rounded-l',
    'rounded-r',
    'text-align',
    'text-left',
    'text-right',
  ]);
});

test('scan allows logical forms and ignores comments', () => {
  const findings = scan([
    {
      path: 'ok.css',
      text: `
margin-inline-start: 1px;
padding-block: 1px;
inset-inline-start: 1px;
text-align: start;
/* margin-left: 1px; */
`,
    },
    {
      path: 'ok.tsx',
      text: `
<div className="ms-2 ps-2 text-start rounded-s border-s start-0" />
<a href="/left-side" />
// ml-2
`,
    },
  ]);
  assert.deepEqual(findings, []);
});

test('scan can write a temp folder of violations', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logical-'));
  fs.writeFileSync(path.join(root, 'bad.css'), 'margin-left: 1px;\n');
  const findings = scan([
    { path: path.join(root, 'bad.css'), text: fs.readFileSync(path.join(root, 'bad.css'), 'utf8') },
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, 'margin-left');
});
