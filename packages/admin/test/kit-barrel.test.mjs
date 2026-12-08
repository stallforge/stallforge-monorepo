import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, exportsOf } from '../tools/gen-kit-barrel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const CONTRACT = [
  'Button',
  'IconButton',
  'Input',
  'Textarea',
  'PasswordInput',
  'NumberInput',
  'MoneyInput',
  'OtpInput',
  'Select',
  'Combobox',
  'Checkbox',
  'CheckboxGroup',
  'RadioGroup',
  'Switch',
  'Field',
  'Fieldset',
  'Form',
  'FormErrorSummary',
  'Tabs',
  'Menu',
  'ContextMenu',
  'Dialog',
  'AlertDialog',
  'SidePanel',
  'Popover',
  'Tooltip',
  'Toast',
  'ToastRegion',
  'Sidebar',
  'NavGroup',
  'NavItem',
  'CommandPalette',
  'DataTable',
  'Pagination',
  'Badge',
  'Banner',
  'Skeleton',
  'Progress',
  'Meter',
  'Breadcrumbs',
  'PageHeader',
  'EmptyState',
  'KeyValueList',
  'Kbd',
  'ScrollRegion',
  'Icon',
  'RoleMatrix',
  'RecoveryCodes',
  'QrCode',
  'Stack',
  'Inline',
  'Grid',
  'Box',
];

function fakeKit(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
  fs.mkdirSync(path.join(root, 'src/kit'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, 'src/kit', name), text);
  }
  return root;
}

test('exportsOf reads function, const, class, type, interface and list exports, with renames', () => {
  const names = exportsOf(
    'export function A() {}\nexport const B = 1;\nexport type C = {};\nexport { d as D, type E };\n',
  );
  assert.deepEqual(names.sort(), ['A', 'B', 'C', 'D', 'E']);
});

test('the barrel lists the files in name order and the vendor file re-exports it', () => {
  const out = build(fakeKit({ 'b.tsx': 'export function B() {}', 'a.tsx': 'export function A() {}' }));
  assert.match(out['src/kit/index.ts'], /export \* from '\.\/a\.tsx';\nexport \* from '\.\/b\.tsx';\n$/);
  assert.match(out['vendor/admin-kit.ts'], /export \* from '\.\.\/src\/kit\/index\.ts';/);
});

test('two files exporting one name are refused', () => {
  assert.throws(
    () => build(fakeKit({ 'a.tsx': 'export function X() {}', 'b.tsx': 'export const X = 1;' })),
    /both a\.tsx and b\.tsx/,
  );
});

test('the committed barrel files equal what a scan writes', () => {
  const out = build(ROOT);
  for (const file of ['src/kit/index.ts', 'vendor/admin-kit.ts']) {
    assert.equal(fs.readFileSync(path.join(ROOT, file), 'utf8'), out[file]);
  }
});

test('every contract name is exported', { skip: process.env.KIT_COMPLETE !== '1' }, () => {
  assert.deepEqual(
    CONTRACT.filter((name) => !build(ROOT).names.includes(name)),
    [],
  );
});
