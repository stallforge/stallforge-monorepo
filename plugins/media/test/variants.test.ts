import assert from 'node:assert/strict';
import test from 'node:test';
import { baseManifest, makePluginDir } from '#sdk/testkit';
import { CHUNK_BYTES } from '../src/common.ts';
import { mediaHost, pngBytes, uploadPng } from './support/host.ts';

function fakeTransformDir() {
  return makePluginDir({
    manifest: baseManifest({
      name: 'fake-transform',
      type: 'media-transform',
      entry: 'index.mjs',
      slots: [{ slot: 'media-transform', mode: 'exclusive' }],
      capabilities: [],
    }),
    files: {
      'index.mjs': `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async transform(input) {
    const resize = (input.operations ?? []).find((op) => op.op === 'resize');
    const width = typeof resize?.width === 'number' ? resize.width : null;
    return {
      content_base64: input.content_base64,
      content_type: 'image/webp',
      width,
      height: width,
    };
  },
};
`,
    },
  });
}

async function uploadLargePng(call: Awaited<ReturnType<typeof mediaHost>>['call'], size: number) {
  const bytes = Buffer.alloc(size, 0);
  pngBytes(1, 1).copy(bytes, 0);
  const begun = await call('POST', '/uploads', {}, { is_private: false });
  const uploadId = (begun.body as { upload_id: string }).upload_id;
  let offset = 0;
  while (offset < bytes.length) {
    const part = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
    const answer = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset, content_base64: part.toString('base64') },
    );
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    offset += part.length;
  }
  const done = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
  assert.equal(done.status, 201, JSON.stringify(done.body));
  return done.body as { id: string; size: number };
}

test('POST /assets/:id/variants writes one row per configured width', async () => {
  const { call, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const made = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.equal(made.status, 200);
    assert.deepEqual(made.body, { status: 'ready', variants: ['w320', 'w640', 'w1280'] });
    const got = await call('GET', `/assets/${id}`, { id });
    const body = got.body as {
      variant_status: string;
      variants: Array<{ name: string; content_type: string }>;
    };
    assert.equal(body.variant_status, 'ready');
    assert.equal(body.variants.length, 3);
    assert.ok(body.variants.every((item) => item.content_type === 'image/webp'));
  } finally {
    await close();
  }
});

test('GET /content/:id?variant returns variant bytes and needs the same signature when private', async () => {
  const { call, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    const { asset, bytes } = await uploadPng(call, { isPrivate: true });
    const id = String(asset.id);
    await call('POST', `/assets/${id}/variants`, { id }, {});
    const link = await call('GET', `/assets/${id}/signed-url`, { id });
    const signed = link.body as { expires: number; sig: string };

    const missingSig = await call('GET', `/content/${id}`, { id }, null, { variant: 'w320' });
    assert.equal(missingSig.status, 403);

    const ok = await call('GET', `/content/${id}`, { id }, null, {
      variant: 'w320',
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(ok.status, 200);
    assert.equal((ok.body as { content_base64: string }).content_base64, bytes.toString('base64'));

    const unknown = await call('GET', `/content/${id}`, { id }, null, {
      variant: 'w999',
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(unknown.status, 404);
  } finally {
    await close();
  }
});

test('running variants twice keeps three rows', async () => {
  const { call, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    await call('POST', `/assets/${id}/variants`, { id }, {});
    const second = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.equal(second.status, 200);
    const got = await call('GET', `/assets/${id}`, { id });
    assert.equal((got.body as { variants: unknown[] }).variants.length, 3);
  } finally {
    await close();
  }
});

test('without a media-transform provider the route skips cleanly', async () => {
  const { call, loadExtra, unload, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    await unload('fake-transform');
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const answer = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { status: 'skipped', reason: 'no_media_transform_provider' });
    const got = await call('GET', `/assets/${id}`, { id });
    const body = got.body as { variant_status: string; variants: unknown[] };
    assert.equal(body.variant_status, 'no_provider');
    assert.equal(body.variants.length, 0);
  } finally {
    await close();
  }
});

test('originals above 700000 bytes are skipped as too_large', async () => {
  const { call, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    const asset = await uploadLargePng(call, 800_000);
    const id = String(asset.id);
    const answer = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { status: 'skipped', reason: 'too_large', limit: 700_000 });
  } finally {
    await close();
  }
});

test('non-image assets answer not_an_image', async () => {
  const { call, host, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    host.setSetting('media', 'allowed_types', 'image/png,application/pdf');
    const begun = await call('POST', '/uploads', {}, { is_private: false });
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const pdf = Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: pdf.toString('base64') },
    );
    const done = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
    const id = String((done.body as { id: string }).id);
    const answer = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.equal(answer.status, 400);
    assert.equal((answer.body as { error: { details: { reason: string } } }).error.details.reason, 'not_an_image');
  } finally {
    await close();
  }
});

test('variant_widths falls back and caps widths', async () => {
  const { call, host, loadExtra, close } = await mediaHost();
  const dir = fakeTransformDir();
  try {
    await loadExtra(dir);
    host.setSetting('media', 'variant_widths', '0,abc');
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const defaults = await call('POST', `/assets/${id}/variants`, { id }, {});
    assert.deepEqual((defaults.body as { variants: string[] }).variants, ['w320', 'w640', 'w1280']);

    host.setSetting('media', 'variant_widths', '100,200,300,400,500,600,700,10001');
    const { asset: second } = await uploadPng(call, { isPrivate: false, bytes: pngBytes(2, 2) });
    const id2 = String(second.id);
    const capped = await call('POST', `/assets/${id2}/variants`, { id: id2 }, {});
    assert.deepEqual((capped.body as { variants: string[] }).variants, [
      'w100',
      'w200',
      'w300',
      'w400',
      'w500',
      'w600',
    ]);
  } finally {
    await close();
  }
});
