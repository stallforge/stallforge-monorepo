import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { documentedRoutes, parseGuide, pathValue, replay, routeKey } from './guide-blocks.mjs';

const doc = `
Text before.

<!-- example: id=sign-in expect=200 keys=token,identity.id save=token:token,me:identity.id -->
\`\`\`http
POST /api/auth/sign-in
Content-Type: application/json

{"email": "{{email}}", "password": "{{password}}", "mode": "bearer"}
\`\`\`

<!-- example: id=read-me expect=200 eq=identity.email:owner@example.test -->
\`\`\`http
GET /api/users/{{me}}
Authorization: Bearer {{token}}
\`\`\`

<!-- example: id=create expect=201 -->
\`\`\`http
POST /api/roles
Authorization: Bearer {{token}}
Idempotency-Key: {{key}}
Content-Type: application/json

{"name": "x"}
\`\`\`
`;

async function stub(handler) {
  const seen = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seen.push({ method: request.method, url: request.url, headers: request.headers, body });
    const [status, json] = handler(request, body, seen.length);
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(json));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((done) => server.close(done)),
  };
}

const good = (request) => {
  if (request.url === '/api/auth/sign-in')
    return [200, { token: 't-1', identity: { id: 'u1', email: 'owner@example.test' } }];
  if (request.url === '/api/users/u1') return [200, { identity: { email: 'owner@example.test' } }];
  return [201, {}];
};

test('blocks parse in order with their tags', () => {
  const blocks = parseGuide(doc);
  assert.deepEqual(
    blocks.map((b) => b.id),
    ['sign-in', 'read-me', 'create'],
  );
  assert.deepEqual(blocks[0].save, { token: 'token', me: 'identity.id' });
  assert.equal(blocks[0].headers['content-type'], 'application/json');
  assert.equal(blocks[1].body, '');
  assert.equal(blocks[2].expect, 201);
});

test('a malformed tag or request line names the block', () => {
  assert.throws(() => parseGuide('<!-- example: id=a -->\n```http\nGET /x\n```'), /a: the tag needs expect/);
  assert.throws(
    () => parseGuide('<!-- example: id=a expect=200 -->\n```http\nFETCH /x\n```'),
    /a: the first line must be METHOD \/path/,
  );
  assert.throws(
    () =>
      parseGuide(
        '<!-- example: id=a expect=200 -->\n```http\nGET /x\n```\n<!-- example: id=a expect=200 -->\n```http\nGET /y\n```',
      ),
    /a: the id is used twice/,
  );
});

test('replay fills placeholders from earlier answers, draws a fresh key per block and runs every block', async () => {
  const server = await stub(good);
  const ran = await replay(parseGuide(doc), {
    base: server.base,
    vars: { email: 'owner@example.test', password: 'pw' },
  });
  await server.close();
  assert.deepEqual(ran, ['sign-in', 'read-me', 'create']);
  assert.equal(server.seen[1].url, '/api/users/u1');
  assert.equal(server.seen[1].headers.authorization, 'Bearer t-1');
  assert.match(server.seen[2].headers['idempotency-key'], /^[0-9a-f]{24}$/);
  assert.equal(JSON.parse(server.seen[0].body).password, 'pw');
});

test('a seeded broken example fails and the message names the block', async () => {
  const wrongStatus = await stub((r) => (r.url === '/api/auth/sign-in' ? [401, { error: {} }] : good(r)));
  await assert.rejects(
    replay(parseGuide(doc), { base: wrongStatus.base, vars: { email: 'a', password: 'b' } }),
    /^Error: sign-in: expected status 200, got 401/,
  );
  await wrongStatus.close();
  const missingKey = await stub((r) => (r.url === '/api/auth/sign-in' ? [200, { token: 't' }] : good(r)));
  await assert.rejects(
    replay(parseGuide(doc), { base: missingKey.base, vars: { email: 'a', password: 'b' } }),
    /^Error: sign-in: the answer has no "identity.id"/,
  );
  await missingKey.close();
  const wrongValue = await stub((r) =>
    r.url === '/api/users/u1' ? [200, { identity: { email: 'other@example.test' } }] : good(r),
  );
  await assert.rejects(
    replay(parseGuide(doc), { base: wrongValue.base, vars: { email: 'a', password: 'b' } }),
    /^Error: read-me: "identity.email" is "other@example.test"/,
  );
  await wrongValue.close();
  await assert.rejects(
    replay(parseGuide(doc), { base: 'http://127.0.0.1:1', vars: {} }),
    /sign-in: the placeholder \{\{email\}\} has no value/,
  );
});

test('documented routes normalise placeholders and parameters to the same form', () => {
  const found = documentedRoutes(
    'Use `GET /api/users/{{me}}` and POST /api/roles/:id/assignments?limit=2 then PUT /api/settings/',
  );
  assert.deepEqual([...found].sort(), ['GET /api/users/:x', 'POST /api/roles/:x/assignments', 'PUT /api/settings']);
  assert.equal(routeKey('DELETE /api/users/:id/assignments/:assignmentId'), 'DELETE /api/users/:x/assignments/:x');
  assert.equal(pathValue({ a: { b: 0 } }, 'a.b'), 0);
});
