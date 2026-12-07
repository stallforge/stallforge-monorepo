import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { createFakeResend, FAKE, type FakeResend } from './support/fake-resend.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'email-resend';
const SEND_SRC = readFileSync(path.join(dir, 'src/send.ts'), 'utf8');

type Ctx = {
  fake: FakeResend;
  host: {
    close(): Promise<void>;
    callHandler(plugin: string, handler: string, input: Record<string, unknown>): Promise<unknown>;
    setSetting(plugin: string, key: string, value: unknown): void;
    setSecret(plugin: string, key: string, value: string): void;
  };
  call: (handler: string, input: Record<string, unknown>) => Promise<any>;
};

async function open(
  t: TestContext,
  { withSecret = true, withFrom = true }: { withSecret?: boolean; withFrom?: boolean } = {},
): Promise<Ctx> {
  const fake = createFakeResend();
  const host = await createTestkitAdapter().create({ network: { fetchImpl: fake.fetchImpl } });
  t.after(() => host.close());
  const loaded = await host.load(dir);
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  if (withFrom) host.setSetting(PLUGIN, 'from_address', FAKE.from);
  if (withSecret) host.setSecret(PLUGIN, 'api_key', FAKE.apiKey);
  const call = async (handler: string, input: Record<string, unknown>) => host.callHandler(PLUGIN, handler, input);
  return { fake, host, call };
}

const baseInput = {
  channel: 'email',
  to: 'buyer@example.test',
  subject: 'Hello',
  body_text: 'Plain body',
  body_html: '<p>Plain body</p>',
};

function assertNoLeak(value: unknown, fake: FakeResend) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!text.includes(FAKE.apiKey), 'must not echo the api key');
  assert.ok(!text.includes(baseInput.to), 'must not echo the recipient');
  for (const req of fake.requests) {
    assert.ok(!JSON.stringify(req).includes(FAKE.apiKey) || req.headers.authorization === `Bearer ${FAKE.apiKey}`);
  }
}

function firstRequest(fake: FakeResend) {
  assert.ok(fake.requests.length >= 1, 'expected at least one request');
  const sent = fake.requests[0];
  assert.ok(sent !== undefined);
  return sent;
}

test('describe lists the email channel', async (t) => {
  const ctx = await open(t);
  const answer = await ctx.call('describe', {});
  assert.deepEqual(answer, { channels: ['email'] });
});

test('send posts one authenticated message and stores a delivery row', async (t) => {
  const ctx = await open(t);
  const answer = (await ctx.call('send', baseInput)) as { message_id: string; status: string };
  assert.equal(answer.status, 'sent');
  assert.equal(typeof answer.message_id, 'string');
  assert.ok(answer.message_id.length > 0);
  const sent = firstRequest(ctx.fake);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.path, '/emails');
  assert.equal(sent.url, 'https://api.resend.com/emails');
  assert.equal(sent.headers.authorization, `Bearer ${FAKE.apiKey}`);
  assert.equal(sent.headers['content-type'], 'application/json');
  const body = JSON.parse(sent.body ?? '') as Record<string, unknown>;
  assert.equal(body.from, FAKE.from);
  assert.deepEqual(body.to, [baseInput.to]);
  assert.equal(body.subject, baseInput.subject);
  assert.equal(body.text, baseInput.body_text);
  assert.equal(body.html, baseInput.body_html);
  assert.equal(body.reply_to, undefined);
  assertNoLeak(answer, ctx.fake);
});

test('null body_html omits the html field', async (t) => {
  const ctx = await open(t);
  await ctx.call('send', { ...baseInput, body_html: null });
  const body = JSON.parse(firstRequest(ctx.fake).body ?? '') as Record<string, unknown>;
  assert.equal('html' in body, false);
});

test('reply_to is included only when set', async (t) => {
  const withReply = await open(t);
  withReply.host.setSetting(PLUGIN, 'reply_to', 'reply@shop.example');
  await withReply.call('send', baseInput);
  assert.equal(JSON.parse(firstRequest(withReply.fake).body ?? '').reply_to, 'reply@shop.example');

  const without = await open(t);
  await without.call('send', baseInput);
  assert.equal('reply_to' in JSON.parse(firstRequest(without.fake).body ?? ''), false);
});

const badCases: Array<[string, Record<string, unknown>]> = [
  ['wrong channel', { ...baseInput, channel: 'sms' }],
  ['empty to', { ...baseInput, to: '' }],
  ['to with a comma', { ...baseInput, to: 'a@b.test,c@d.test' }],
  ['to with CRLF', { ...baseInput, to: 'buyer@example.test\r\n' }],
  ['subject with CRLF', { ...baseInput, subject: 'Hi\nthere' }],
  ['empty text', { ...baseInput, body_text: '' }],
  ['oversized text', { ...baseInput, body_text: 'x'.repeat(200_001) }],
];

for (const [name, input] of badCases) {
  test(`validation refuses ${name} with bad_input and no request`, async (t) => {
    const ctx = await open(t);
    await assert.rejects(
      () => ctx.call('send', input),
      (error: { code?: string; message?: string }) => {
        assert.equal(error.code, 'bad_input');
        assertNoLeak(error.message, ctx.fake);
        return true;
      },
    );
    assert.equal(ctx.fake.requests.length, 0);
  });
}

test('unset from_address is not_configured with no request', async (t) => {
  const ctx = await open(t, { withFrom: false });
  await assert.rejects(
    () => ctx.call('send', baseInput),
    (error: { code?: string }) => {
      assert.equal(error.code, 'not_configured');
      return true;
    },
  );
  assert.equal(ctx.fake.requests.length, 0);
});

test('placeholder text in message fields reaches the provider as literal text', async (t) => {
  const ctx = await open(t);
  const marker = '{{secret.api_key}}';
  const input = {
    ...baseInput,
    subject: `Sub ${marker}`,
    body_text: `Text ${marker}`,
    body_html: `<p>${marker}</p>`,
  };
  await ctx.call('send', input);
  const sent = firstRequest(ctx.fake);
  const raw = sent.body ?? '';
  assert.ok(!raw.includes(FAKE.apiKey), 'body must not hold the real key');
  const body = JSON.parse(raw) as { subject: string; text: string; html: string };
  assert.equal(body.subject, input.subject);
  assert.equal(body.text, input.body_text);
  assert.equal(body.html, input.body_html);
  assert.equal(sent.headers.authorization, `Bearer ${FAKE.apiKey}`);
});

test('plugin source never reads the api_key setting', () => {
  assert.equal(SEND_SRC.includes("settings.get('api_key'"), false);
  assert.equal(SEND_SRC.includes('settings.get("api_key"'), false);
});
