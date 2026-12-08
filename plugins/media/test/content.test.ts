import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { mediaHost, pngBytes, SIGNING_KEY, uploadPng } from './support/host.ts';

test('private asset rejects missing, malformed, expired, flipped and cross-asset signatures', async () => {
  const { call, close } = await mediaHost();
  try {
    const { asset } = await uploadPng(call, { isPrivate: true });
    const id = String(asset.id);
    const link = await call('GET', `/assets/${id}/signed-url`, { id });
    const signed = link.body as { expires: number; sig: string };

    const missing = await call('GET', `/content/${id}`, { id });
    assert.equal(missing.status, 403);

    const malformed = await call('GET', `/content/${id}`, { id }, null, { expires: 'not-a-number', sig: signed.sig });
    assert.equal(malformed.status, 403);

    const past = Math.floor(Date.now() / 1000) - 10;
    const expiredSig = createHmac('sha256', SIGNING_KEY).update(`${id}:${past}`).digest('hex');
    const expired = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(past),
      sig: expiredSig,
    });
    assert.equal(expired.status, 403);

    const flipped = `${signed.sig.slice(0, -1)}${signed.sig.endsWith('a') ? 'b' : 'a'}`;
    const tampered = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(signed.expires),
      sig: flipped,
    });
    assert.equal(tampered.status, 403);

    const other = await uploadPng(call, { isPrivate: true, bytes: pngBytes(2, 2) });
    const otherId = String(other.asset.id);
    const cross = await call('GET', `/content/${otherId}`, { id: otherId }, null, {
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(cross.status, 403);

    const ok = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(ok.status, 200);
  } finally {
    await close();
  }
});

test('unknown asset id with a bad signature answers 403 without revealing not_found', async () => {
  const { call, close } = await mediaHost();
  try {
    const id = '01unknown000000000000000000';
    const past = Math.floor(Date.now() / 1000) + 60;
    const fake = createHmac('sha256', SIGNING_KEY).update(`${id}:${past}`).digest('hex');
    const flipped = `${fake.slice(0, -1)}${fake.endsWith('a') ? 'b' : 'a'}`;
    const bad = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(past),
      sig: flipped,
    });
    assert.equal(bad.status, 403);
  } finally {
    await close();
  }
});

test('public asset answers without signature; private carries private cache-control', async () => {
  const { call, close } = await mediaHost();
  try {
    const pub = await uploadPng(call, { isPrivate: false });
    const pubId = String(pub.asset.id);
    const publicAnswer = await call('GET', `/content/${pubId}`, { id: pubId });
    assert.equal(publicAnswer.status, 200);
    assert.match(String(publicAnswer.headers['cache-control'] ?? ''), /public/);

    const priv = await uploadPng(call, { isPrivate: true });
    const privId = String(priv.asset.id);
    const link = await call('GET', `/assets/${privId}/signed-url`, { id: privId });
    const signed = link.body as { expires: number; sig: string };
    const privateAnswer = await call('GET', `/content/${privId}`, { id: privId }, null, {
      expires: String(signed.expires),
      sig: signed.sig,
    });
    assert.equal(privateAnswer.status, 200);
    assert.equal(privateAnswer.headers['cache-control'], 'private, no-store');
  } finally {
    await close();
  }
});

test('unset signing_key makes signed-url secret_not_set and verify answers 403', async () => {
  const { call, close } = await mediaHost({ setSigningKey: false });
  try {
    const { asset } = await uploadPng(call, { isPrivate: true });
    const id = String(asset.id);
    const link = await call('GET', `/assets/${id}/signed-url`, { id });
    assert.equal(link.status, 409);
    assert.equal((link.body as { error: { code: string } }).error.code, 'secret_not_set');

    const past = Math.floor(Date.now() / 1000) + 60;
    const fake = createHmac('sha256', SIGNING_KEY).update(`${id}:${past}`).digest('hex');
    const verify = await call('GET', `/content/${id}`, { id }, null, {
      expires: String(past),
      sig: fake,
    });
    assert.equal(verify.status, 403);
  } finally {
    await close();
  }
});

test('offset and length select a range; past the end returns empty content_base64', async () => {
  const { call, close } = await mediaHost();
  try {
    const bytes = pngBytes(1, 1);
    const { asset } = await uploadPng(call, { isPrivate: false, bytes });
    const id = String(asset.id);
    const mid = await call('GET', `/content/${id}`, { id }, null, { offset: 8, length: 4 });
    assert.equal(mid.status, 200);
    const midBody = mid.body as { content_base64: string; offset: number; next_offset: number | null; size: number };
    assert.equal(midBody.offset, 8);
    assert.equal(Buffer.from(midBody.content_base64, 'base64').length, 4);
    assert.equal(midBody.next_offset, 12);
    assert.equal(midBody.size, bytes.length);

    const past = await call('GET', `/content/${id}`, { id }, null, { offset: bytes.length, length: 10 });
    assert.equal(past.status, 200);
    const pastBody = past.body as { content_base64: string; next_offset: number | null };
    assert.equal(pastBody.content_base64, '');
    assert.equal(pastBody.next_offset, null);
  } finally {
    await close();
  }
});
