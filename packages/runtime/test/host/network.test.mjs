import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createSecrets } from '../../src/host/areas.mjs';
import { createNetworkArea, isPrivateAddress } from '../../src/host/network.mjs';
import { hostParts, putSecret, SECRET } from './helpers.mjs';

const manifests = {
  alpha: { name: 'alpha', network: { domains: ['127.0.0.1'] }, settings: [{ key: 'api_secret', type: 'secret' }] },
  far: { name: 'far', network: { domains: ['10.1.2.3', 'rebound.example.test', 'ok.example.test'] }, settings: [] },
  ints: {
    name: 'ints',
    network: { domains: ['127.0.0.1', 'localhost'], integer_amount_host: '127.0.0.1' },
    settings: [],
  },
  dyn: {
    name: 'dyn',
    capabilities: ['network:fetch', 'network:fetch_dynamic'],
    settings: [{ key: 'api_secret', type: 'secret' }],
  },
};
const code = (fn) =>
  Promise.resolve()
    .then(fn)
    .then(
      () => null,
      (error) => error.code,
    );

function serve(t, handler) {
  return new Promise((resolve) => {
    const hits = { count: 0 };
    const server = http.createServer((req, res) => {
      hits.count += 1;
      handler(req, res);
    });
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(done);
          }),
      );
      resolve({ base: `http://127.0.0.1:${server.address().port}`, hits });
    });
  });
}
async function area(t, options = {}) {
  const { parts, manifestOf } = await hostParts(t, manifests);
  await putSecret(parts, 'alpha', 'api_secret');
  const secrets = createSecrets({ vault: parts.vault, store: parts.store, manifestOf });
  return createNetworkArea({ manifestOf, secrets, allowLoopback: true, ...options });
}

test('a declared loopback call returns status, lower-case headers, text and json', async (t) => {
  const net = await area(t);
  const { base } = await serve(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Thing': 'a' });
    res.end('{"ok":true,"n":3}');
  });
  const out = await net.call('alpha', 'fetch', [`${base}/x`, { response: 'json' }]);
  assert.deepEqual(
    [out.status, out.headers['x-thing'], out.body_text, out.json],
    [200, 'a', '{"ok":true,"n":3}', { ok: true, n: 3 }],
  );
});

test('secret placeholders are filled in by the host and a secret in the answer is redacted', async (t) => {
  const net = await area(t);
  const { base } = await serve(t, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'X-Echo': req.headers.authorization });
      res.end(`auth=${req.headers.authorization};body=${Buffer.concat(chunks)}`);
    });
  });
  const out = await net.call('alpha', 'fetch', [
    `${base}/`,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer {{secret.api_secret}}' },
      body: '{"k":"{{secret.api_secret}}"}',
    },
  ]);
  assert.ok(!out.body_text.includes(SECRET) && !out.headers['x-echo'].includes(SECRET));
  assert.equal(out.body_text, 'auth=Bearer [redacted];body={"k":"{{secret.api_secret}}"}');
  assert.equal(
    await code(() => net.call('alpha', 'fetch', [`${base}/`, { headers: { A: '{{secret.nope}}' } }])),
    'unknown_setting',
  );
});

test('undeclared domains, bad urls, methods, headers, bodies and timeouts are refused before any call', async (t) => {
  const net = await area(t);
  const { base, hits } = await serve(t, (_req, res) => res.end('x'));
  const local = base.replace('127.0.0.1', 'localhost');
  const cases = [
    [local, {}, 'network_domain_denied'],
    ['not a url', {}, 'bad_input'],
    [5, {}, 'bad_input'],
    ['ftp://127.0.0.1/', {}, 'bad_input'],
    [`${base}/`, { method: 'TRACE' }, 'bad_input'],
    [`${base}/`, { headers: { A: 1 } }, 'bad_input'],
    [`${base}/`, { body: 5 }, 'bad_input'],
    [`${base}/`, { timeout_ms: 0 }, 'bad_input'],
    [`${base}/`, { response: 'xml' }, 'bad_input'],
    [`${base}/`, { method: 'POST', body: '{"amount":5}' }, 'bad_input'],
  ];
  for (const [url, init, wanted] of cases)
    assert.equal(await code(() => net.call('alpha', 'fetch', [url, init])), wanted, `${url} ${JSON.stringify(init)}`);
  assert.equal(hits.count, 0);
});

test('the declared integer amount host receives an integer amount in a json body, sent unchanged', async (t) => {
  const net = await area(t);
  const received = [];
  const { base } = await serve(t, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push(Buffer.concat(chunks).toString('utf8'));
      res.end('{"amount":29900}');
    });
  });
  for (const body of [
    '{"amount":29900,"currency":"INR"}',
    '{"amount":0}',
    '{"notes":{"amount":5}}',
    '{"amount":"100"}',
  ]) {
    const out = await net.call('ints', 'fetch', [`${base}/v1/orders`, { method: 'POST', body }]);
    assert.equal(out.status, 200, body);
  }
  assert.deepEqual(received, [
    '{"amount":29900,"currency":"INR"}',
    '{"amount":0}',
    '{"notes":{"amount":5}}',
    '{"amount":"100"}',
  ]);
  assert.equal(
    await code(() => net.call('ints', 'fetch', [`${base}/v1/orders`, { response: 'json' }])),
    'bad_response_json',
    'answers keep the money rule',
  );
});

test('the integer amount exception refuses floats, negatives, unsafe integers, other money fields and other hosts', async (t) => {
  const net = await area(t);
  const { base, hits } = await serve(t, (_req, res) => res.end('x'));
  const other = base.replace('127.0.0.1', 'localhost');
  const cases = [
    ['ints', base, '{"amount":1.5}'],
    ['ints', base, '{"amount":-1}'],
    ['ints', base, '{"amount":9007199254740993}'],
    ['ints', base, '{"price":5}'],
    ['ints', base, '{"refund_amount":5}'],
    ['ints', base, '{"total_minor":5}'],
    ['ints', base, '{"amount":5,"created_at":5}'],
    ['ints', other, '{"amount":5}'],
    ['alpha', base, '{"amount":5}'],
  ];
  for (const [plugin, url, body] of cases) {
    const failure = await net.call(plugin, 'fetch', [`${url}/`, { method: 'POST', body }]).then(
      () => null,
      (error) => error,
    );
    assert.equal(failure?.code, 'bad_input', `${plugin} ${url} ${body}`);
  }
  assert.equal(hits.count, 0);
});

test('without the loopback allowance only https to public addresses works', async (t) => {
  const net = await area(t, {
    allowLoopback: false,
    resolve: async (host) =>
      host === 'rebound.example.test'
        ? [{ address: '10.0.0.8', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async () => new Response('fine'),
  });
  assert.equal(await code(() => net.call('alpha', 'fetch', ['http://127.0.0.1/', {}])), 'bad_input');
  assert.equal(await code(() => net.call('far', 'fetch', ['https://10.1.2.3/', {}])), 'network_address_denied');
  assert.equal(
    await code(() => net.call('far', 'fetch', ['https://rebound.example.test/', {}])),
    'network_address_denied',
  );
  assert.equal((await net.call('far', 'fetch', ['https://ok.example.test/', {}])).body_text, 'fine');
});

test('redirects are not followed, big answers and silent servers are cut off, money numbers in a json answer are refused', async (t) => {
  const net = await area(t);
  const { base } = await serve(t, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
      res.end();
    } else if (req.url === '/big') {
      res.writeHead(200);
      res.write(Buffer.alloc(600_000, 97));
      res.end(Buffer.alloc(600_000, 97));
    } else if (req.url === '/money') {
      res.writeHead(200);
      res.end('{"amount":12}');
    } else if (req.url === '/silent') {
      /* never answers */
    }
  });
  assert.equal((await net.call('alpha', 'fetch', [`${base}/redirect`, {}])).status, 302);
  assert.equal(await code(() => net.call('alpha', 'fetch', [`${base}/big`, {}])), 'payload_too_large');
  assert.equal(await code(() => net.call('alpha', 'fetch', [`${base}/silent`, { timeout_ms: 80 }])), 'network_timeout');
  assert.equal(
    await code(() => net.call('alpha', 'fetch', [`${base}/money`, { response: 'json' }])),
    'bad_response_json',
  );
  assert.equal((await net.call('alpha', 'fetch', [`${base}/money`, { response: 'text' }])).body_text, '{"amount":12}');
});

test('private address ranges', () => {
  for (const address of [
    '127.0.0.1',
    '10.2.3.4',
    '172.16.0.1',
    '172.31.255.1',
    '192.168.1.1',
    '169.254.1.1',
    '0.0.0.0',
    '100.64.0.1',
    '224.0.0.1',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:10.0.0.1',
  ])
    assert.equal(isPrivateAddress(address), true, address);
  for (const address of [
    '93.184.216.34',
    '172.32.0.1',
    '8.8.8.8',
    '2606:4700::1111',
    '::ffff:93.184.216.34',
    'example.test',
  ])
    assert.equal(isPrivateAddress(address), false, address);
});

function dynamicArea(t, answers) {
  const resolved = [];
  const sent = [];
  const resolve = async (host) => {
    resolved.push(host);
    return typeof answers === 'function' ? answers(resolved.length) : answers;
  };
  const pinned = async (request) => {
    sent.push(request);
    return { status: 200, headers: { 'Content-Type': 'text/plain' }, bytes: Buffer.from('pinned') };
  };
  return area(t, { allowLoopback: false, resolve, pinned }).then((net) => ({ net, resolved, sent }));
}

test('a dynamic plugin reaches an undeclared public https host through the pinned request', async (t) => {
  const { net, sent } = await dynamicArea(t, [{ address: '93.184.216.34', family: 4 }]);
  const out = await net.call('dyn', 'fetch', ['https://hooks.example.test/in', { method: 'POST', body: '{"a":"b"}' }]);
  assert.deepEqual([out.status, out.headers['content-type'], out.body_text], [200, 'text/plain', 'pinned']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url.hostname, 'hooks.example.test');
  assert.deepEqual([sent[0].method, sent[0].body], ['POST', '{"a":"b"}']);
});

test('a plugin without the dynamic capability still only reaches declared domains', async (t) => {
  const { net, resolved, sent } = await dynamicArea(t, [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(
    await code(() => net.call('alpha', 'fetch', ['https://hooks.example.test/', {}])),
    'network_domain_denied',
  );
  assert.deepEqual([resolved.length, sent.length], [0, 0]);
});

test('a dynamic call resolves once and pins the first checked address with its family', async (t) => {
  const { net, resolved, sent } = await dynamicArea(t, [
    { address: '2606:4700:4700::1111', family: 6 },
    { address: '93.184.216.34', family: 4 },
  ]);
  await net.call('dyn', 'fetch', ['https://hooks.example.test/a', {}]);
  await net.call('dyn', 'fetch', ['https://hooks.example.test/b', {}]);
  assert.deepEqual(resolved, ['hooks.example.test', 'hooks.example.test']);
  assert.deepEqual(
    sent.map((item) => [item.address, item.family]),
    [
      ['2606:4700:4700::1111', 6],
      ['2606:4700:4700::1111', 6],
    ],
  );
});

test('a dynamic call fills secret placeholders and redacts a secret echoed by the pinned answer', async (t) => {
  const resolve = async () => [{ address: '93.184.216.34', family: 4 }];
  const pinned = async (request) => ({
    status: 200,
    headers: { 'x-echo': request.headers.Authorization },
    bytes: Buffer.from(request.headers.Authorization),
  });
  const { parts, manifestOf } = await hostParts(t, manifests);
  await putSecret(parts, 'dyn', 'api_secret');
  const secrets = createSecrets({ vault: parts.vault, store: parts.store, manifestOf });
  const net = createNetworkArea({ manifestOf, secrets, resolve, pinned });
  const out = await net.call('dyn', 'fetch', [
    'https://hooks.example.test/',
    { headers: { Authorization: 'Bearer {{secret.api_secret}}' } },
  ]);
  assert.deepEqual([out.headers['x-echo'], out.body_text], ['Bearer [redacted]', 'Bearer [redacted]']);
});

test('rebinding: a resolver that answers public then private cannot move the second call', async (t) => {
  const { net, resolved, sent } = await dynamicArea(t, (count) =>
    count === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }],
  );
  await net.call('dyn', 'fetch', ['https://rebind.example.test/', {}]);
  assert.equal(
    await code(() => net.call('dyn', 'fetch', ['https://rebind.example.test/', {}])),
    'network_address_denied',
  );
  assert.equal(resolved.length, 2);
  assert.deepEqual(
    sent.map((item) => item.address),
    ['93.184.216.34'],
  );
});

test('a dynamic answer that mixes a public and a private address is refused', async (t) => {
  const { net, sent } = await dynamicArea(t, [
    { address: '93.184.216.34', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ]);
  assert.equal(
    await code(() => net.call('dyn', 'fetch', ['https://mixed.example.test/', {}])),
    'network_address_denied',
  );
  assert.equal(sent.length, 0);
});

test('a resolver answering a hex IPv4-mapped loopback (::ffff:7f00:1) is refused', async (t) => {
  const { net, sent } = await dynamicArea(t, [{ address: '::ffff:7f00:1', family: 6 }]);
  assert.equal(
    await code(() => net.call('dyn', 'fetch', ['https://mapped.example.test/', {}])),
    'network_address_denied',
  );
  assert.equal(sent.length, 0);
});

test('an empty or failing lookup is network_failed for a dynamic call', async (t) => {
  const empty = await dynamicArea(t, []);
  assert.equal(await code(() => empty.net.call('dyn', 'fetch', ['https://none.example.test/', {}])), 'network_failed');
  const broken = await dynamicArea(t, () => {
    throw new Error('lookup failed');
  });
  assert.equal(await code(() => broken.net.call('dyn', 'fetch', ['https://none.example.test/', {}])), 'network_failed');
  assert.equal(empty.sent.length + broken.sent.length, 0);
});

test('dynamic mode refuses literal IPs, local names, credentials and http before any lookup', async (t) => {
  const { net, resolved, sent } = await dynamicArea(t, [{ address: '93.184.216.34', family: 4 }]);
  const mapped = new URL('https://[::ffff:127.0.0.1]/').hostname;
  const cases = [
    [`https://${mapped}/`, 'network_address_denied'],
    ['https://[::ffff:7f00:1]/', 'network_address_denied'],
    ['https://127.0.0.1/', 'network_address_denied'],
    ['https://93.184.216.34/', 'network_address_denied'],
    ['https://localhost/', 'network_address_denied'],
    ['https://x.internal/', 'network_address_denied'],
    ['https://printer.local/', 'network_address_denied'],
    ['https://u:p@host.example/', 'bad_input'],
    ['https://u@host.example/', 'bad_input'],
    ['http://host.example/', 'bad_input'],
  ];
  for (const [url, wanted] of cases) assert.equal(await code(() => net.call('dyn', 'fetch', [url, {}])), wanted, url);
  const credentials = await net.call('dyn', 'fetch', ['https://u:p@host.example/', {}]).then(
    () => null,
    (error) => error.details?.reason,
  );
  assert.equal(credentials, 'bad_url');
  assert.deepEqual([resolved.length, sent.length], [0, 0]);
});

test('a dynamic 302 to a private address comes back as a status with no second request', async (t) => {
  const resolved = [];
  const sent = [];
  const net = await area(t, {
    allowLoopback: false,
    resolve: async (host) => {
      resolved.push(host);
      return [{ address: '93.184.216.34', family: 4 }];
    },
    pinned: async (request) => {
      sent.push(request);
      return { status: 302, headers: { location: 'http://169.254.169.254/latest' }, bytes: Buffer.alloc(0) };
    },
  });
  const out = await net.call('dyn', 'fetch', ['https://hooks.example.test/', {}]);
  assert.deepEqual([out.status, out.headers.location], [302, 'http://169.254.169.254/latest']);
  assert.deepEqual([resolved.length, sent.length], [1, 1]);
});

test('a static plugin is refused when its declared domain resolves into a newly blocked range', async (t) => {
  const net = await area(t, {
    allowLoopback: false,
    resolve: async () => [{ address: '198.18.0.5', family: 4 }],
    fetchImpl: async () => new Response('should not run'),
  });
  assert.equal(await code(() => net.call('far', 'fetch', ['https://ok.example.test/', {}])), 'network_address_denied');
});
