import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createEdgeChain } from '../../src/admin-api/edge.mjs';

async function withEdgeDir(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-edge-'));
  try {
    for (const [name, source] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), source);
    }
    await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('no edge leaves fetch behaviour identical', async () => {
  await withEdgeDir({}, async (dir) => {
    const { wrapFetch } = await createEdgeChain(() => ({}), { dir });
    const base = async () => new Response('ok', { status: 200 });
    const wrapped = wrapFetch(base);
    assert.equal(wrapped, base);
    assert.equal(await (await wrapped()).text(), 'ok');
  });
});

test('an edge can short-circuit a request', async () => {
  await withEdgeDir(
    {
      'alpha.edge.mjs': `export function createEdge() {
  return async () => new Response('blocked', { status: 418 });
}
`,
    },
    async (dir) => {
      const { wrapFetch } = await createEdgeChain(() => ({}), { dir });
      const wrapped = wrapFetch(async () => new Response('next', { status: 200 }));
      const response = await wrapped(new Request('http://localhost/admin'));
      assert.equal(response.status, 418);
      assert.equal(await response.text(), 'blocked');
    },
  );
});

test('an edge can add a response header and order follows file name', async () => {
  await withEdgeDir(
    {
      'b-second.edge.mjs': `export function createEdge() {
  return async (request, env, next) => {
    request.headers.append('x-seen', 'b');
    const response = await next(request, env);
    const headers = new Headers(response.headers);
    headers.set('x-second', '2');
    return new Response(response.body, { status: response.status, headers });
  };
}
`,
      'a-first.edge.mjs': `export function createEdge() {
  return async (request, env, next) => {
    request.headers.append('x-seen', 'a');
    const response = await next(request, env);
    const headers = new Headers(response.headers);
    headers.set('x-first', '1');
    return new Response(response.body, { status: response.status, headers });
  };
}
`,
    },
    async (dir) => {
      const { wrapFetch, modules } = await createEdgeChain(() => ({}), { dir });
      assert.deepEqual([...modules], ['a-first.edge.mjs', 'b-second.edge.mjs']);
      let seen = null;
      const wrapped = wrapFetch(async (request) => {
        seen = request.headers.get('x-seen');
        return new Response('body', { status: 200 });
      });
      const response = await wrapped(new Request('http://localhost/admin'));
      assert.equal(seen, 'a, b');
      assert.equal(response.headers.get('x-first'), '1');
      assert.equal(response.headers.get('x-second'), '2');
    },
  );
});

test('an edge that throws yields an internal error without a stack', async () => {
  await withEdgeDir(
    {
      'boom.edge.mjs': `export function createEdge() {
  return async () => {
    throw new Error('secret stack should not leak');
  };
}
`,
    },
    async (dir) => {
      const { wrapFetch } = await createEdgeChain(() => ({}), { dir });
      const wrapped = wrapFetch(async () => new Response('next', { status: 200 }));
      const response = await wrapped(new Request('http://localhost/admin'));
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error.code, 'internal_error');
      assert.equal(JSON.stringify(body).includes('secret stack'), false);
    },
  );
});
