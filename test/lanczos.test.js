import test from 'node:test';
import assert from 'node:assert/strict';
import { resampleRGBA } from '../js/lanczos.js';

function solid(w, h, [r, g, b, a]) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
  }
  return px;
}

test('a solid colour stays that colour when scaling up and down', () => {
  const src = solid(40, 30, [200, 100, 50, 255]);
  for (const [dw, dh] of [[80, 64], [16, 8]]) {
    const out = resampleRGBA(src, 40, 30, { x: 0, y: 0, w: 40, h: 30 }, dw, dh);
    assert.equal(out.length, dw * dh * 4);
    for (let i = 0; i < out.length; i += 4) {
      assert.deepEqual([...out.slice(i, i + 4)], [200, 100, 50, 255]);
    }
  }
});

test('same-size resampling of a whole-pixel box reproduces the source', () => {
  const src = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < src.length; i++) src[i] = i % 4 === 3 ? 255 : (i * 37) % 256;
  const out = resampleRGBA(src, 32, 32, { x: 0, y: 0, w: 32, h: 32 }, 32, 32);
  assert.deepEqual(out, src);
});

test('transparent pixels do not bleed their hidden colour into edges', () => {
  // Left half opaque black, right half fully transparent but "red" underneath.
  const src = solid(16, 16, [0, 0, 0, 255]);
  for (let y = 0; y < 16; y++) {
    for (let x = 8; x < 16; x++) {
      src.set([255, 0, 0, 0], (y * 16 + x) * 4);
    }
  }
  const out = resampleRGBA(src, 16, 16, { x: 0, y: 0, w: 16, h: 16 }, 64, 64);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] > 16) assert.ok(out[i] < 20, `red ${out[i]} at alpha ${out[i + 3]}`);
  }
});
