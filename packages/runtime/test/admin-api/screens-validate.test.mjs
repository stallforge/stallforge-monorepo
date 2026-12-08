import assert from 'node:assert/strict';
import test from 'node:test';
import { validateScreenText } from '../../src/admin-api/screens/validate.mjs';

function page(extraChildren = [], props = { title: 'Orders' }) {
  return {
    component: 'Page',
    props,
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

function textOf(tree) {
  return `${JSON.stringify(tree, null, 2)}\n`;
}

function hasProblem(result, snippet) {
  return result.problems.some((item) => item.message.includes(snippet));
}

test('a valid page tree is accepted with an outline', () => {
  const result = validateScreenText(textOf(page()));
  assert.equal(result.valid, true);
  assert.deepEqual(result.problems, []);
  assert.ok(result.outline.some((item) => item.component === 'Page'));
  assert.ok(result.outline.some((item) => item.component === 'DataTable'));
});

test('refuses a string that contains a raw HTML marker', () => {
  const tree = page([{ component: 'Text', props: { text: 'Hello <b>world</b>' } }]);
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'raw HTML') || hasProblem(result, '"<"'));
});

test('refuses a style key', () => {
  const tree = page();
  tree.style = { color: 'red' };
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'style'));
});

test('refuses a script key', () => {
  const tree = page();
  tree.script = 'alert(1)';
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'script'));
});

test('refuses an on* event key', () => {
  const tree = page();
  tree.onClick = 'doThing';
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'onClick') || hasProblem(result, 'raw HTML'));
});

test('refuses a javascript: URL', () => {
  const tree = page([{ component: 'Link', props: { text: 'Go', to: 'javascript:alert(1)' } }]);
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'javascript') || hasProblem(result, 'https') || hasProblem(result, 'url must be'));
});

test('refuses a data: URL', () => {
  const tree = page([
    { component: 'Image', props: { source: 'data:image/png;base64,aaa', alt: 'x', decorative: false } },
  ]);
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'data') || hasProblem(result, 'https') || hasProblem(result, 'url'));
});

test('refuses an http URL', () => {
  const tree = page([{ component: 'Link', props: { text: 'Go', to: 'http://example.test' } }]);
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'http') || hasProblem(result, 'https') || hasProblem(result, 'url'));
});

test('refuses a protocol-relative URL', () => {
  const tree = page([{ component: 'Link', props: { text: 'Go', to: '//evil.example/x' } }]);
  const result = validateScreenText(textOf(tree));
  assert.equal(result.valid, false);
  assert.ok(hasProblem(result, 'protocol-relative') || hasProblem(result, 'https') || hasProblem(result, 'url'));
});

test('accepts an https URL and an admin route id', () => {
  const httpsTree = page([{ component: 'Link', props: { text: 'Docs', to: 'https://example.test/docs' } }]);
  const routeTree = page([{ component: 'Link', props: { text: 'Orders', to: 'route:orders.list' } }]);
  assert.equal(validateScreenText(textOf(httpsTree)).valid, true);
  assert.equal(validateScreenText(textOf(routeTree)).valid, true);
});

test('refuses each core-owned component with a platform-managed message', () => {
  for (const name of ['LoginForm', 'PasswordChange', 'MfaEnrollment', 'SecretField']) {
    const tree = page([{ component: name, props: {} }]);
    const result = validateScreenText(textOf(tree));
    assert.equal(result.valid, false, name);
    assert.ok(
      result.problems.some((item) => item.message.includes(name) && item.message.toLowerCase().includes('platform')),
      `${name}: ${JSON.stringify(result.problems)}`,
    );
  }
});

test('lists missing locale text when a locale map lacks the requested locale and en', () => {
  const tree = page([], { title: { 'fr-FR': 'Commandes' } });
  const result = validateScreenText(textOf(tree), { locale: 'en-IN' });
  assert.ok(result.missing_text.some((item) => item.path.includes('title') && item.locale === 'en-IN'));
});

test('problems carry line and column and are capped at 50', () => {
  const kids = Array.from({ length: 60 }, (_, i) => ({
    component: 'Text',
    props: { text: `bad <${i}>` },
  }));
  const result = validateScreenText(textOf(page(kids)));
  assert.equal(result.valid, false);
  assert.ok(result.problems.length <= 50);
  assert.ok(result.problems.every((item) => item.line >= 1 && item.column >= 1));
});
