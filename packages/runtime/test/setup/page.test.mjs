import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { ACK_TEXT } from '../../src/database/tls-policy.mjs';
import { renderSetupPage } from '../../src/setup/page.mjs';
import { bootWithDatabase, skipPg } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

function nonce() {
  return randomBytes(16).toString('base64url');
}

test('renderSetupPage returns one HTML document with a strict CSP', () => {
  const n = nonce();
  const { html, csp } = renderSetupPage({ nonce: n, stage: 'setup' });
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, new RegExp(`script-src 'nonce-${n}'`));
  assert.match(csp, new RegExp(`style-src 'nonce-${n}'`));
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal((html.match(/<script nonce=/g) || []).length, 1);
  assert.equal((html.match(/<style nonce=/g) || []).length, 1);
  assert.match(html, new RegExp(`nonce="${n}"`));
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /\son\w+=/i);
  assert.match(html, /name="token"/);
  assert.match(html, /name="owner_url"/);
  assert.match(html, /name="runtime_url"/);
  assert.match(html, /type="password"[^>]*name="owner_url"|name="owner_url"[^>]*type="password"/);
  assert.match(html, /<option value="verify-full" selected>/);
  assert.match(html, /id="acknowledgement"/);
  assert.equal(html.includes(ACK_TEXT), true);
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotMatch(script, /innerHTML/);
  assert.match(script, /textContent/);
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'setup-page.js' }));
});

test('GET /setup negotiates HTML vs JSON', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const json = await h.call('GET', '/setup');
  assert.equal(json.status, 200);
  assert.match(json.headers.get('content-type') ?? '', /application\/json/);
  const body = await json.json();
  assert.equal(body.stage, 'setup');

  const html = await h.call('GET', '/setup', { headers: { accept: 'text/html' } });
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8');
  const csp = html.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-/);
  const text = await html.text();
  assert.match(text, /<!doctype html>/i);
  assert.equal((text.match(/<script nonce=/g) || []).length, 1);
});

test('GET /admin/setup serves the document in the system stage', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const { adminSession } = await import('./helpers.mjs');
  await adminSession(h);
  const closed = await h.call('GET', '/setup', { headers: { accept: 'text/html' } });
  assert.equal(closed.status, 404);
  const page = await h.call('GET', '/admin/setup', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const text = await page.text();
  assert.match(text, /name="signin-email"/);
});
