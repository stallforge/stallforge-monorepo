import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generate } from '../tools/generate.mjs';
import { lintSpec, operationsOf } from '../tools/lib/spec.mjs';
import { identifier, toTs } from '../tools/lib/typescript.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const SYNTHETIC = {
  openapi: '3.1.0',
  info: { title: 'Synthetic', version: '0.0.1' },
  servers: [{ url: 'https://shop-api.example.test' }],
  components: {
    schemas: {
      ErrorEnvelope: {
        type: 'object',
        additionalProperties: false,
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            additionalProperties: false,
            required: ['code', 'message'],
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
      },
      Widget: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'tags', 'meta'],
        properties: {
          id: { type: 'string' },
          name: { type: ['string', 'null'] },
          tags: { type: 'array', items: { type: 'string' } },
          meta: { type: 'object', additionalProperties: { type: 'string' } },
          kind: { enum: ['a', 'b'] },
          flag: { const: true },
          count: { type: 'integer' },
          either: {
            oneOf: [{ type: 'string' }, { type: 'number' }],
          },
          both: {
            allOf: [
              { type: 'object', additionalProperties: false, properties: { x: { type: 'string' } } },
              { type: 'object', additionalProperties: false, properties: { y: { type: 'number' } } },
            ],
          },
        },
      },
    },
    parameters: {
      AuthHeader: {
        name: 'X-Demo-Token',
        in: 'header',
        required: true,
        schema: { type: 'string' },
      },
    },
  },
  paths: {
    '/widgets/{widget_id}': {
      post: {
        operationId: 'createWidget',
        tags: ['Widgets'],
        summary: 'Create a widget',
        'x-route': { plugin: 'widgets', handler: 'create' },
        security: [{ publishableKey: [] }],
        parameters: [
          { name: 'widget_id', in: 'path', required: true, schema: { type: 'string' } },
          { $ref: '#/components/parameters/AuthHeader' },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Widget' },
            },
          },
        },
        responses: {
          200: {
            description: 'ok',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Widget' } },
            },
          },
          201: {
            description: 'created',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Widget' } },
            },
          },
          400: {
            description: 'bad',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
            },
          },
          403: {
            description: 'denied',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
            },
          },
        },
      },
    },
  },
};

test('lintSpec flags missing operationId, x-route, bad refs and unsupported keywords', () => {
  const problems = lintSpec({
    openapi: '3.1.0',
    paths: {
      '/x/{id}': {
        get: {
          tags: ['T'],
          security: [{}],
          responses: { 200: { description: 'ok' } },
          parameters: [{ name: 'wrong', in: 'path', required: true, schema: { type: 'string' } }],
        },
      },
      '/y': {
        get: {
          operationId: 'dup',
          tags: ['T'],
          'x-route': { core: true },
          security: [{}],
          responses: {
            200: {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    discriminator: { propertyName: 'a' },
                  },
                },
              },
            },
            403: { description: 'no' },
          },
        },
      },
      '/z': {
        get: {
          operationId: 'dup',
          tags: ['T'],
          'x-route': { core: true },
          security: [{}],
          responses: {
            200: {
              description: 'ok',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Missing' } },
              },
            },
            403: { description: 'no' },
          },
        },
      },
    },
  });
  const text = problems.join('\n');
  assert.match(text, /operationId/);
  assert.match(text, /x-route/);
  assert.match(text, /duplicate/);
  assert.match(text, /\$ref|Missing/);
  assert.match(text, /path parameter|\{id\}/);
  assert.match(text, /additionalProperties|discriminator|unsupported/i);
});

test('identifier refuses hostile names', () => {
  assert.throws(() => identifier('evil;boom'), /safe identifier/);
  assert.throws(() => identifier('1bad'), /safe identifier/);
  assert.equal(identifier('ListProducts'), 'ListProducts');
});

test('toTs maps OpenAPI features used by the storefront document', () => {
  assert.equal(toTs({ type: 'string' }), 'string');
  assert.equal(toTs({ type: ['string', 'null'] }), 'string | null');
  assert.equal(toTs({ type: 'integer' }), 'number');
  assert.equal(toTs({ type: 'boolean' }), 'boolean');
  assert.equal(toTs({ enum: ['a', 'b'] }), '"a" | "b"');
  assert.equal(toTs({ const: 1 }), '1');
  assert.equal(toTs({ type: 'array', items: { type: 'string' } }), 'Array<string>');
  assert.equal(toTs({ $ref: '#/components/schemas/Widget' }), 'Widget');
  assert.match(toTs({ oneOf: [{ type: 'string' }, { type: 'number' }] }), /string \| number/);
  assert.match(
    toTs({
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: { id: { type: 'string' }, label: { type: 'string' } },
    }),
    /id: string/,
  );
  assert.match(toTs({ type: 'object', additionalProperties: { type: 'number' } }), /Record<string, number>/);
});

test('generate refuses a document that fails lintSpec', () => {
  assert.throws(() => generate({ openapi: '3.1.0', paths: { '/a': { get: { tags: ['T'], responses: {} } } } }), /lint/);
});

test('synthetic document generates types that compile and a client that posts correctly', async () => {
  const files = generate(SYNTHETIC);
  assert.match(files['src/generated/types.d.ts'], /export type Widget/);
  assert.match(files['src/generated/client.mjs'], /createWidget/);
  assert.match(files['docs/api-reference.md'], /createWidget|Create a widget|POST/);
  assert.doesNotMatch(files['docs/api-reference.md'], /pk_[A-Za-z0-9]{43}/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfc-gen-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src/generated'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src/generated/types.d.ts'), files['src/generated/types.d.ts']);
    fs.writeFileSync(path.join(tmp, 'src/generated/client.d.ts'), files['src/generated/client.d.ts']);
    fs.writeFileSync(
      path.join(tmp, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2023',
          lib: ['es2023', 'dom'],
          types: [],
        },
        include: ['src/generated/**/*.d.ts'],
      }),
    );
    const tsc = path.join(ROOT, '../../node_modules/.bin/tsc');
    if (!fs.existsSync(tsc)) {
      console.log('skipping synthetic tsc compile: tsc binary missing');
    } else {
      const result = spawnSync(tsc, ['--noEmit', '-p', path.join(tmp, 'tsconfig.json')], {
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const ops = operationsOf(SYNTHETIC);
  assert.equal(ops[0].operationId, 'createWidget');
  assert.equal(
    ops[0].parameters.some((p) => p.name === 'X-Demo-Token'),
    true,
  );

  await new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.url, '/widgets/wid_1');
        assert.equal(req.headers['x-demo-token'], 'tok_example');
        assert.equal(req.headers['content-type'], 'application/json');
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        assert.equal(body.id, 'wid_1');
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      } catch (error) {
        reject(error);
        res.statusCode = 500;
        res.end('err');
      }
    });
    server.listen(0, '127.0.0.1', async () => {
      try {
        const { port } = server.address();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfc-run-'));
        fs.mkdirSync(path.join(dir, 'src/generated'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src/runtime.mjs'), fs.readFileSync(path.join(ROOT, 'src/runtime.mjs')));
        fs.writeFileSync(path.join(dir, 'src/generated/client.mjs'), files['src/generated/client.mjs']);
        const mod = await import(path.join(dir, 'src/generated/client.mjs'));
        const client = mod.createStorefrontClient({
          baseUrl: `http://127.0.0.1:${port}/`,
          publishableKey: 'pk_example',
        });
        const result = await client.createWidget({
          widget_id: 'wid_1',
          'X-Demo-Token': 'tok_example',
          body: {
            id: 'wid_1',
            name: null,
            tags: ['a'],
            meta: { color: 'blue' },
          },
        });
        assert.equal(result.ok, true);
        assert.equal(result.status, 201);
        fs.rmSync(dir, { recursive: true, force: true });
        server.close(() => resolve());
      } catch (error) {
        server.close(() => reject(error));
      }
    });
  });
});
