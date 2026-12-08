import assert from 'node:assert/strict';
import test from 'node:test';
import * as components from '../src/admin/components.mjs';
import { LIMITS, TREE_MAX_BYTES, TREE_MAX_DEPTH, TREE_MAX_NODES } from '../src/admin/limits.mjs';

const { COMPONENTS, CORE_OWNED, checkScreenTree } = components;

const REGISTRY_NAMES = [
  'Page',
  'Section',
  'Stack',
  'Columns',
  'Tabs',
  'Divider',
  'Heading',
  'Text',
  'Badge',
  'Banner',
  'Link',
  'Image',
  'Icon',
  'Money',
  'DateTime',
  'Number',
  'KeyValueList',
  'EmptyState',
  'DataTable',
  'RecordView',
  'List',
  'Form',
  'ActionButton',
  'ActionMenu',
];

function pageTree(extraChildren = []) {
  return {
    component: 'Page',
    props: { title: 'Orders' },
    children: [
      {
        component: 'Section',
        props: { heading: 'List' },
        children: [
          {
            component: 'DataTable',
            props: {
              source: { route: 'orders.list' },
              columns: [{ field: 'id', label: 'Id' }],
            },
          },
          ...extraChildren,
        ],
      },
    ],
  };
}

function hasMessage(errors, snippet) {
  return errors.some((item) => item.message.includes(snippet));
}

test('a page with a section and data table validates', () => {
  assert.equal(typeof checkScreenTree, 'function');
  const errors = checkScreenTree(pageTree());
  assert.deepEqual(errors, []);
});

test('a tree whose root is not Page is refused', () => {
  const errors = checkScreenTree({
    component: 'Section',
    props: { heading: 'Nope' },
    children: [],
  });
  assert.ok(errors.length > 0);
});

test('a tree with two Page nodes is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'Outer' },
    children: [{ component: 'Page', props: { title: 'Inner' }, children: [] }],
  });
  assert.ok(errors.length > 0);
});

test('an unknown component name is refused with the exact message', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [{ component: 'Marquee', props: {}, children: [] }],
  });
  assert.ok(hasMessage(errors, 'Marquee is not an available component.'));
});

test('core-owned component names are refused with the exact message', () => {
  for (const name of CORE_OWNED ?? ['LoginForm', 'PasswordChange', 'MfaEnrollment', 'SecretField']) {
    const errors = checkScreenTree({
      component: 'Page',
      props: { title: 'X' },
      children: [{ component: name, props: {}, children: [] }],
    });
    assert.ok(hasMessage(errors, `${name} is not an available component.`), name);
  }
});

test('a string prop containing < is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'Hello <b>x</b>' },
    children: [],
  });
  assert.ok(errors.length > 0);
});

test('an unknown props key is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X', mystery: 'no' },
    children: [],
  });
  assert.ok(errors.length > 0);
});

test('a non-https non-route URL is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [{ component: 'Link', props: { text: 'Go', to: 'http://evil.test' }, children: [] }],
  });
  assert.ok(errors.length > 0);
});

test('an Image without alt is refused unless decorative is true', () => {
  const bad = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [
      {
        component: 'Image',
        props: { source: 'https://cdn.example.test/a.png' },
        children: [],
      },
    ],
  });
  assert.ok(bad.length > 0);
  const ok = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [
      {
        component: 'Image',
        props: { source: 'https://cdn.example.test/a.png', decorative: true, alt: '' },
        children: [],
      },
    ],
  });
  assert.deepEqual(ok, []);
});

test('a Heading that skips a level is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [{ component: 'Heading', props: { text: 'Jump', level: 3 }, children: [] }],
  });
  assert.ok(errors.length > 0);
});

test('duplicate Tabs ids are refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [
      {
        component: 'Tabs',
        props: {
          items: [
            { id: 'one', label: 'One' },
            { id: 'one', label: 'Again' },
          ],
        },
        children: [],
      },
    ],
  });
  assert.ok(errors.length > 0);
});

test('a binding that is not a bind object is refused', () => {
  const errors = checkScreenTree({
    component: 'Page',
    props: { title: 'X' },
    children: [
      {
        component: 'Money',
        props: { amount: '1+2', currency: { bind: 'order.currency' } },
        children: [],
      },
    ],
  });
  assert.ok(errors.length > 0);
});

test('a locale map string prop is accepted and refused when a value has < or a bad key', () => {
  const ok = checkScreenTree({
    component: 'Page',
    props: { title: { en: 'Orders', 'en-IN': 'Orders' } },
    children: [],
  });
  assert.deepEqual(ok, []);
  const badValue = checkScreenTree({
    component: 'Page',
    props: { title: { en: 'Orders <x>' } },
    children: [],
  });
  assert.ok(badValue.length > 0);
  const badKey = checkScreenTree({
    component: 'Page',
    props: { title: { '!!': 'Orders' } },
    children: [],
  });
  assert.ok(badKey.length > 0);
});

test('size depth and node limits are refused', () => {
  assert.equal(TREE_MAX_BYTES, 262144);
  assert.equal(TREE_MAX_DEPTH, 12);
  assert.equal(TREE_MAX_NODES, 2000);
  const deep = { component: 'Page', props: { title: 'X' }, children: [] };
  let cursor = deep;
  for (let i = 0; i < TREE_MAX_DEPTH + 2; i++) {
    const next = { component: 'Section', props: { heading: `L${i}` }, children: [] };
    cursor.children = [next];
    cursor = next;
  }
  assert.ok(checkScreenTree(deep).length > 0);

  const many = {
    component: 'Page',
    props: { title: 'X' },
    children: Array.from({ length: TREE_MAX_NODES }, (_, i) => ({
      component: 'Text',
      props: { text: `n${i}` },
      children: [],
    })),
  };
  assert.ok(checkScreenTree(many).length > 0);

  const huge = {
    component: 'Page',
    props: { title: 'x'.repeat(TREE_MAX_BYTES) },
    children: [],
  };
  assert.ok(checkScreenTree(huge, { limits: LIMITS }).length > 0);
});

test('the UI schema accepts known widgets and visibleWhen operators and refuses other keys or deep nesting', async () => {
  const fs = await import('node:fs');
  const AjvModule = (await import('ajv/dist/2020.js')).default;
  const Ajv2020 = AjvModule.default ?? AjvModule;
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/ui-schema.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  const validate = ajv.compile(schema);
  assert.equal(
    validate({
      api_url: { 'ui:widget': 'text', help: 'API host', order: 1, placeholder: 'https://' },
      mode: {
        'ui:widget': 'select',
        visibleWhen: { equals: { field: 'enabled', value: true } },
      },
    }),
    true,
    JSON.stringify(validate.errors),
  );
  assert.equal(validate({ api_url: { mystery: true } }), false);
  const deep = {
    field: {
      visibleWhen: {
        all: [
          {
            any: [
              {
                all: [
                  {
                    any: [
                      {
                        all: [{ equals: { field: 'a', value: 1 } }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };
  assert.equal(validate(deep), false);
});

test('every registry component name from the contract list is present', () => {
  assert.ok(COMPONENTS);
  for (const name of REGISTRY_NAMES) {
    assert.ok(COMPONENTS[name], name);
  }
  assert.equal(Object.keys(COMPONENTS).length, REGISTRY_NAMES.length);
});

test('dangerouslySetInnerHTML is never referenced in the registry module', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../src/admin/components.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('dangerouslySetInnerHTML'), false);
});
