import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaHost, pdfBytes, pngBytes, svgBytes, uploadPng } from './support/host.ts';

test('private upload completes, signed link returns the same bytes', async () => {
  const { call, close } = await mediaHost();
  try {
    const bytes = pngBytes(1, 1);
    const { asset } = await uploadPng(call, { isPrivate: true, bytes });
    assert.equal(asset.content_type, 'image/png');
    assert.equal(asset.size, bytes.length);
    assert.equal(asset.is_private, true);
    assert.equal(asset.width, 1);
    assert.equal(asset.height, 1);
    assert.equal('path' in asset, false);
    assert.equal('storage_path' in asset, false);

    const id = String(asset.id);
    const link = await call('GET', `/assets/${id}/signed-url`, { id });
    assert.equal(link.status, 200);
    const signed = link.body as { url: string; expires: number; sig: string };
    assert.match(signed.url, new RegExp(`^/plugins/media/content/${id}\\?expires=`));

    const content = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(content.status, 200);
    const body = content.body as { content_base64: string; content_type: string };
    assert.equal(body.content_type, 'image/png');
    assert.equal(body.content_base64, bytes.toString('base64'));
  } finally {
    await close();
  }
});

test('PDF is refused by default and accepted when allowed_types includes application/pdf', async () => {
  const { call, host, close } = await mediaHost();
  try {
    const bytes = pdfBytes();
    const begun = await call('POST', '/uploads', {}, { is_private: false });
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const refused = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: bytes.toString('base64') },
    );
    assert.equal(refused.status, 400);
    assert.equal((refused.body as { error: { code: string; details: { reason: string } } }).error.code, 'bad_input');
    assert.equal(
      (refused.body as { error: { details: { reason: string } } }).error.details.reason,
      'unsupported_media_type',
    );

    host.setSetting('media', 'allowed_types', 'image/jpeg,image/png,image/webp,image/gif,application/pdf');
    const begun2 = await call('POST', '/uploads', {}, { is_private: false });
    const uploadId2 = (begun2.body as { upload_id: string }).upload_id;
    const accepted = await call(
      'POST',
      `/uploads/${uploadId2}/chunks`,
      { id: uploadId2 },
      { offset: 0, content_base64: bytes.toString('base64') },
    );
    assert.equal(accepted.status, 200);
    const done = await call('POST', `/uploads/${uploadId2}/complete`, { id: uploadId2 }, {});
    assert.equal(done.status, 201);
    assert.equal((done.body as { content_type: string }).content_type, 'application/pdf');
  } finally {
    await close();
  }
});

test('SVG is refused even when allowed_types lists image/svg+xml', async () => {
  const { call, host, close } = await mediaHost();
  try {
    host.setSetting('media', 'allowed_types', 'image/jpeg,image/png,image/svg+xml');
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const refused = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: svgBytes().toString('base64') },
    );
    assert.equal(refused.status, 400);
    assert.equal(
      (refused.body as { error: { details: { reason: string } } }).error.details.reason,
      'unsupported_media_type',
    );
  } finally {
    await close();
  }
});

test('chunk body with content_type, filename or extra keys is bad_input', async () => {
  const { call, close } = await mediaHost();
  try {
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const bytes = pngBytes();
    for (const body of [
      { offset: 0, content_base64: bytes.toString('base64'), content_type: 'image/png' },
      { offset: 0, content_base64: bytes.toString('base64'), filename: 'x.png' },
      { offset: 0, content_base64: bytes.toString('base64'), extra: true },
    ]) {
      const answer = await call('POST', `/uploads/${uploadId}/chunks`, { id: uploadId }, body);
      assert.equal(answer.status, 400);
      assert.equal((answer.body as { error: { code: string } }).error.code, 'bad_input');
    }
  } finally {
    await close();
  }
});

test('first chunk shorter than 12 bytes is unsupported_media_type', async () => {
  const { call, close } = await mediaHost();
  try {
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const short = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]);
    const answer = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: short.toString('base64') },
    );
    assert.equal(answer.status, 400);
    assert.equal(
      (answer.body as { error: { details: { reason: string } } }).error.details.reason,
      'unsupported_media_type',
    );
  } finally {
    await close();
  }
});

test('chunk over max_bytes aborts and further chunks conflict', async () => {
  const { call, host, close } = await mediaHost();
  try {
    host.setSetting('media', 'max_bytes', 600);
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const first = Buffer.concat([pngBytes(1, 1), Buffer.alloc(400 - 33, 0)]);
    assert.equal(first.length, 400);
    const ok = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: first.toString('base64') },
    );
    assert.equal(ok.status, 200);

    const second = Buffer.alloc(400, 1);
    const over = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 400, content_base64: second.toString('base64') },
    );
    assert.equal(over.status, 413);
    assert.equal(
      (over.body as { error: { code: string; details: { limit: number } } }).error.code,
      'payload_too_large',
    );
    assert.equal((over.body as { error: { details: { limit: number } } }).error.details.limit, 600);

    const next = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 400, content_base64: second.toString('base64') },
    );
    assert.equal(next.status, 409);
    assert.equal((next.body as { error: { code: string } }).error.code, 'conflict');
  } finally {
    await close();
  }
});

test('chunk whose offset is not the received count answers conflict', async () => {
  const { call, close } = await mediaHost();
  try {
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const bytes = pngBytes();
    await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: bytes.toString('base64') },
    );
    const wrong = await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: bytes.toString('base64') },
    );
    assert.equal(wrong.status, 409);
    assert.equal((wrong.body as { error: { code: string; details: { received: number } } }).error.code, 'conflict');
    assert.equal((wrong.body as { error: { details: { received: number } } }).error.details.received, bytes.length);
  } finally {
    await close();
  }
});

test('complete with nothing received is bad_input; complete twice answers conflict', async () => {
  const { call, close } = await mediaHost();
  try {
    const begun = await call('POST', '/uploads', {}, {});
    const uploadId = (begun.body as { upload_id: string }).upload_id;
    const empty = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
    assert.equal(empty.status, 400);
    assert.equal((empty.body as { error: { code: string } }).error.code, 'bad_input');

    const bytes = pngBytes();
    await call(
      'POST',
      `/uploads/${uploadId}/chunks`,
      { id: uploadId },
      { offset: 0, content_base64: bytes.toString('base64') },
    );
    const first = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
    assert.equal(first.status, 201);
    const second = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
    assert.equal(second.status, 409);
    assert.equal((second.body as { error: { code: string } }).error.code, 'conflict');
  } finally {
    await close();
  }
});

test('GET /assets lists managed assets without storage_path', async () => {
  const { call, close } = await mediaHost();
  try {
    const priv = await uploadPng(call, { isPrivate: true });
    const pub = await uploadPng(call, { isPrivate: false, bytes: pngBytes(2, 2) });
    const all = await call('GET', '/assets', {}, null, { limit: 50 });
    assert.equal(all.status, 200);
    const allBody = all.body as { items: Array<Record<string, unknown>>; next_cursor: string | null };
    assert.ok(allBody.items.some((item) => item.id === priv.asset.id));
    assert.ok(allBody.items.some((item) => item.id === pub.asset.id));
    assert.equal(JSON.stringify(allBody).includes('storage_path'), false);

    const onlyPrivate = await call('GET', '/assets', {}, null, { is_private: 'true' });
    assert.equal(onlyPrivate.status, 200);
    const privateItems = (onlyPrivate.body as { items: Array<{ id: string; is_private: boolean }> }).items;
    assert.ok(privateItems.every((item) => item.is_private === true));
    assert.ok(privateItems.some((item) => item.id === priv.asset.id));
    assert.equal(
      privateItems.some((item) => item.id === pub.asset.id),
      false,
    );
  } finally {
    await close();
  }
});

test('GET /assets/:id returns the asset with variants and no storage_path', async () => {
  const { call, close } = await mediaHost();
  try {
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const got = await call('GET', `/assets/${id}`, { id });
    assert.equal(got.status, 200);
    const body = got.body as Record<string, unknown>;
    assert.equal(body.id, id);
    assert.ok(Array.isArray(body.variants));
    assert.equal((body.variants as unknown[]).length, 0);
    assert.equal(JSON.stringify(body).includes('storage_path'), false);

    const missing = await call('GET', '/assets/no-such-asset', { id: 'no-such-asset' });
    assert.equal(missing.status, 404);
  } finally {
    await close();
  }
});

test('PUT /assets/:id sets alt_text, width and height', async () => {
  const { call, close } = await mediaHost();
  try {
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const ok = await call('PUT', `/assets/${id}`, { id }, { alt_text: 'Mug', width: 10, height: 12 });
    assert.equal(ok.status, 200);
    const body = ok.body as { alt_text: string; width: number; height: number };
    assert.equal(body.alt_text, 'Mug');
    assert.equal(body.width, 10);
    assert.equal(body.height, 12);

    const badKey = await call('PUT', `/assets/${id}`, { id }, { alt_text: 'x', path: 'nope' });
    assert.equal(badKey.status, 400);
    const badAlt = await call('PUT', `/assets/${id}`, { id }, { alt_text: 'x'.repeat(501) });
    assert.equal(badAlt.status, 400);
    const badSide = await call('PUT', `/assets/${id}`, { id }, { width: 0 });
    assert.equal(badSide.status, 400);
  } finally {
    await close();
  }
});

test('DELETE /assets/:id removes the file and content becomes not_found', async () => {
  const { call, close } = await mediaHost();
  try {
    const { asset } = await uploadPng(call, { isPrivate: false });
    const id = String(asset.id);
    const deleted = await call('DELETE', `/assets/${id}`, { id });
    assert.equal(deleted.status, 200);
    const again = await call('DELETE', `/assets/${id}`, { id });
    assert.equal(again.status, 404);
    const content = await call('GET', `/content/${id}`, { id });
    assert.equal(content.status, 404);
  } finally {
    await close();
  }
});

test('PUT /files/:file_id/meta upserts one row per file id', async () => {
  const { call, close } = await mediaHost();
  try {
    const first = await call(
      'PUT',
      '/files/core-file-1/meta',
      { file_id: 'core-file-1' },
      {
        alt_text: 'One',
        width: 3,
        height: 4,
      },
    );
    assert.equal(first.status, 201);
    const second = await call(
      'PUT',
      '/files/core-file-1/meta',
      { file_id: 'core-file-1' },
      {
        alt_text: 'Two',
        width: 5,
        height: null,
      },
    );
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, { file_id: 'core-file-1', alt_text: 'Two', width: 5, height: null });

    const bad = await call('PUT', '/files/bad id!/meta', { file_id: 'bad id!' }, { alt_text: 'x' });
    assert.equal(bad.status, 400);
  } finally {
    await close();
  }
});

test('GET /store/files/:file_id/meta returns only public fields', async () => {
  const { call, close } = await mediaHost();
  try {
    await call(
      'PUT',
      '/files/core-file-2/meta',
      { file_id: 'core-file-2' },
      {
        alt_text: 'Store',
        width: 8,
        height: 9,
      },
    );
    const got = await call('GET', '/store/files/core-file-2/meta', { file_id: 'core-file-2' });
    assert.equal(got.status, 200);
    assert.deepEqual(got.body, {
      file_id: 'core-file-2',
      alt_text: 'Store',
      width: 8,
      height: 9,
    });
    const missing = await call('GET', '/store/files/missing-file/meta', { file_id: 'missing-file' });
    assert.equal(missing.status, 404);
  } finally {
    await close();
  }
});
