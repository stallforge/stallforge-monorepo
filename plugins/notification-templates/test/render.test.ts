import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { escapeHtml, formatMinor, renderTemplate, validateTemplate } from '../src/render.ts';

describe('notification template renderer', () => {
  test('escapeHtml maps the five HTML-special characters', () => {
    assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
    assert.equal(escapeHtml('plain'), 'plain');
  });

  test('renderTemplate escapes a script value in subject, html and text', () => {
    const rendered = renderTemplate(
      {
        subject: 'Hi {{name}}',
        body_html: '<p>{{name}}</p>',
        body_text: 'Hello {{name}}',
      },
      { name: '<script>alert(1)</script>' },
    );
    assert.equal(rendered.subject, 'Hi &lt;script&gt;alert(1)&lt;/script&gt;');
    assert.equal(rendered.body_html, '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    assert.equal(rendered.body_text, 'Hello &lt;script&gt;alert(1)&lt;/script&gt;');
  });

  test('validateTemplate refuses raw markers and unclosed tags', () => {
    assert.ok(validateTemplate('{{{x}}}').some((p) => p.includes('raw or logic')));
    assert.ok(validateTemplate('{{&x}}').some((p) => p.includes('raw or logic')));
    assert.ok(validateTemplate('{{#if x}}').some((p) => p.includes('raw or logic')));
    assert.ok(validateTemplate('Hello {{name').some((p) => p.includes('unclosed')));
    assert.deepEqual(validateTemplate('Hello {{ order_number }} and {{order.number}}'), []);
  });

  test('dotted names resolve and missing variables become empty strings', () => {
    const rendered = renderTemplate(
      {
        subject: 'Order {{order.number}} {{missing}}',
        body_html: '{{order.number}}',
        body_text: '{{missing}}',
      },
      { order: { number: 'A1' } },
    );
    assert.equal(rendered.subject, 'Order A1 ');
    assert.equal(rendered.body_html, 'A1');
    assert.equal(rendered.body_text, '');
  });

  test('CRLF in a rendered subject becomes a space', () => {
    const rendered = renderTemplate(
      { subject: 'Line {{name}}', body_html: 'x', body_text: 'x' },
      { name: 'one\r\ntwo' },
    );
    assert.equal(rendered.subject, 'Line one two');
    assert.equal(rendered.subject.includes('\n'), false);
    assert.equal(rendered.subject.includes('\r'), false);
  });

  test('formatMinor uses currency exponents without floats', () => {
    assert.equal(formatMinor('123450', 'INR'), '1234.50 INR');
    assert.equal(formatMinor('123450', 'JPY'), '123450 JPY');
  });
});
