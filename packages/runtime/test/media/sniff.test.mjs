import assert from 'node:assert/strict';
import test from 'node:test';
import { looksLikeSvg, sniffRaster } from '../../src/media/sniff.mjs';

const bytes = (...parts) =>
  Uint8Array.from(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p)))));
const pad = (head, n = 32) => bytes(head, new Uint8Array(Math.max(0, n - head.length)));

test('the four raster signatures are recognised', () => {
  assert.equal(sniffRaster(pad([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffRaster(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffRaster(pad('GIF87a')), 'image/gif');
  assert.equal(sniffRaster(pad('GIF89a')), 'image/gif');
  assert.equal(sniffRaster(bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 ', new Uint8Array(8))), 'image/webp');
});

test('near misses are null', () => {
  assert.equal(sniffRaster(pad([0xff, 0xd8, 0x00])), null);
  assert.equal(sniffRaster(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b])), null);
  assert.equal(sniffRaster(pad('GIF88a')), null);
  assert.equal(sniffRaster(bytes('RIFF', [1, 2, 3, 4], 'WAVEfmt ', new Uint8Array(8))), null);
  assert.equal(sniffRaster(bytes('RIFF', [1, 2, 3, 4], 'WEBX', new Uint8Array(8))), null);
});

test('SVG, HTML and XML starts are null, with or without whitespace, a byte order mark or upper case', () => {
  for (const text of [
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    '  \n\t<svg></svg>',
    '\ufeff<svg></svg>',
    '<?xml version="1.0"?><svg></svg>',
    '<!DOCTYPE html><html></html>',
    '<!doctype svg PUBLIC "x">',
    '<html><script>alert(1)</script></html>',
    '<HTML>',
    '<SVG onload=alert(1)>',
  ]) {
    assert.equal(sniffRaster(Buffer.from(text.padEnd(40, ' '), 'utf8')), null, text);
  }
});

test('under 12 bytes is null even with a valid signature, and so are empty and non-byte inputs', () => {
  assert.equal(sniffRaster(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), null);
  assert.equal(sniffRaster(new Uint8Array(0)), null);
  assert.equal(sniffRaster(Uint8Array.from(Buffer.from('GIF89a'))), null);
  for (const bad of [null, undefined, 'GIF89a......', 5, {}]) assert.equal(sniffRaster(bad), null);
});

test('the function takes bytes only, so a client header cannot reach it', () => {
  assert.equal(sniffRaster.length, 1);
});

test('looksLikeSvg finds an svg root after a prolog, a comment or whitespace, and nothing else', () => {
  assert.equal(looksLikeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), true);
  assert.equal(looksLikeSvg(Buffer.from('<?xml version="1.0"?>\n<!-- c -->\n<svg/>')), true);
  assert.equal(looksLikeSvg(Buffer.from('<html><svg/></html>')), false);
  assert.equal(looksLikeSvg(Buffer.from('plain text <svg>')), false);
  assert.equal(looksLikeSvg(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), false);
});
