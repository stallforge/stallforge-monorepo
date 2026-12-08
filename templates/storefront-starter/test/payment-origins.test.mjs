import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutCsp, cleanOrigin, loadPaymentOrigins } from '../src/lib/payment-origins.ts';

const lists = (over = {}) => ({
  script_src: [],
  frame_src: [],
  connect_src: [],
  img_src: [],
  style_src: [],
  font_src: [],
  ...over,
});
const clientOf = (answer) => {
  const calls = { n: 0 };
  return {
    calls,
    getPaymentOrigins: async () => {
      calls.n += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
};

test('cleanOrigin accepts only exact lower-case https origins', () => {
  assert.equal(cleanOrigin('https://js.pay.example'), 'https://js.pay.example');
  assert.equal(cleanOrigin('https://js.pay.example:8443'), 'https://js.pay.example:8443');
  for (const bad of [
    'http://js.pay.example',
    'https://js.pay.example/',
    'https://js.pay.example/x',
    'https://JS.pay.example',
    'https://*.pay.example',
    '*',
    'https://u:p@js.pay.example',
    "https://a.example' 'unsafe",
    'https://a.example;b',
    '',
  ]) {
    assert.equal(cleanOrigin(bad), null, bad);
  }
});

test('one bad value voids the answer and a failure is not cached for long', async () => {
  let clock = 1_000;
  const bad = clientOf({
    ok: true,
    body: { combined: lists({ script_src: ['https://js.pay.example', 'https://js.pay.example/x'] }) },
  });
  assert.deepEqual(await loadPaymentOrigins(bad, () => clock), { ok: false });
  await loadPaymentOrigins(bad, () => clock);
  assert.equal(bad.calls.n, 1);
  clock += 5_001;
  await loadPaymentOrigins(bad, () => clock);
  assert.equal(bad.calls.n, 2);
});

test('network failure and non-2xx are failure results; success is cached for sixty seconds', async () => {
  assert.deepEqual(await loadPaymentOrigins(clientOf(new Error('down')), () => 0), { ok: false });
  assert.deepEqual(await loadPaymentOrigins(clientOf({ ok: false, status: 503 }), () => 0), { ok: false });
  let clock = 0;
  const good = clientOf({ ok: true, body: { combined: lists({ script_src: ['https://js.pay.example'] }) } });
  const first = await loadPaymentOrigins(good, () => clock);
  clock += 59_000;
  await loadPaymentOrigins(good, () => clock);
  assert.equal(good.calls.n, 1);
  assert.equal(first.ok, true);
});

test('checkoutCsp returns only the six directives, deduplicated and capped, and null on failure', () => {
  const many = Array.from({ length: 150 }, (_, i) => `https://h${i}.pay.example`);
  const extra = checkoutCsp(null, {
    ok: true,
    origins: lists({ script_src: ['https://js.pay.example', 'https://js.pay.example'], frame_src: many }),
  });
  assert.deepEqual(extra['script-src'], ['https://js.pay.example']);
  assert.equal(extra['frame-src'].length, 100);
  assert.equal(extra['img-src'], undefined);
  assert.equal(checkoutCsp(null, { ok: false }), null);
});
