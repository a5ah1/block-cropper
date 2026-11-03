// Lanczos3 resampling of RGBA pixels, using the same two-pass approach as Pillow's
// Image.resize(..., Image.LANCZOS). When downscaling, the kernel widens with the scale factor,
// which prevents aliasing. Partly transparent pixels are premultiplied so edges don't pick up
// the colour hidden under transparent areas.

const SUPPORT = 3;

function sinc(x) {
  if (x === 0) return 1;
  const px = x * Math.PI;
  return Math.sin(px) / px;
}

const lanczos3 = (x) => (x > -SUPPORT && x < SUPPORT ? sinc(x) * sinc(x / SUPPORT) : 0);

/** Weights for each output position, covering the source range [start, start + length). */
function buildWeights(inSize, start, length, outSize) {
  const scale = length / outSize;
  const filterScale = Math.max(scale, 1);
  const support = SUPPORT * filterScale;
  const kernelSize = Math.ceil(support) * 2 + 1;
  const firsts = new Int32Array(outSize);
  const counts = new Int32Array(outSize);
  const weights = new Float64Array(outSize * kernelSize);

  for (let i = 0; i < outSize; i++) {
    const middle = start + (i + 0.5) * scale;
    const first = Math.max(0, Math.trunc(middle - support + 0.5));
    const last = Math.min(inSize, Math.trunc(middle + support + 0.5));
    const count = last - first;
    const offset = i * kernelSize;
    let total = 0;
    for (let k = 0; k < count; k++) {
      const w = lanczos3((k + first - middle + 0.5) / filterScale);
      weights[offset + k] = w;
      total += w;
    }
    if (total !== 0) for (let k = 0; k < count; k++) weights[offset + k] /= total;
    firsts[i] = first;
    counts[i] = count;
  }
  return { firsts, counts, weights, kernelSize };
}

function hasTransparency(rgba) {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
}

function premultiplied(rgba) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    out[i] = rgba[i] * a;
    out[i + 1] = rgba[i + 1] * a;
    out[i + 2] = rgba[i + 2] * a;
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

function unpremultiply(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0 || a === 255) continue;
    const f = 255 / a;
    rgba[i] *= f;
    rgba[i + 1] *= f;
    rgba[i + 2] *= f;
  }
}

/**
 * Resamples the region `box` ({x, y, w, h}, may be fractional) of an RGBA image to dw by dh.
 * Pixels just outside the box contribute to the kernel, so the source should include them.
 * Returns a Uint8ClampedArray of dw * dh * 4 values.
 */
export function resampleRGBA(pixels, sw, sh, box, dw, dh) {
  const transparent = hasTransparency(pixels);
  const src = transparent ? premultiplied(pixels) : pixels;
  const horizontal = buildWeights(sw, box.x, box.w, dw);
  const vertical = buildWeights(sh, box.y, box.h, dh);

  // Only the source rows the vertical pass will read need the horizontal pass.
  const firstRow = vertical.firsts[0];
  const lastRow = vertical.firsts[dh - 1] + vertical.counts[dh - 1];
  const rows = lastRow - firstRow;
  const temp = new Uint8ClampedArray(dw * rows * 4);

  for (let row = 0; row < rows; row++) {
    const rowOffset = (row + firstRow) * sw * 4;
    let t = row * dw * 4;
    for (let x = 0; x < dw; x++, t += 4) {
      const first = horizontal.firsts[x];
      const count = horizontal.counts[x];
      const weightOffset = x * horizontal.kernelSize;
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < count; k++) {
        const w = horizontal.weights[weightOffset + k];
        const p = rowOffset + (first + k) * 4;
        r += src[p] * w;
        g += src[p + 1] * w;
        b += src[p + 2] * w;
        a += src[p + 3] * w;
      }
      temp[t] = r;
      temp[t + 1] = g;
      temp[t + 2] = b;
      temp[t + 3] = a;
    }
  }

  const out = new Uint8ClampedArray(dw * dh * 4);
  const stride = dw * 4;
  for (let y = 0; y < dh; y++) {
    const first = vertical.firsts[y] - firstRow;
    const count = vertical.counts[y];
    const weightOffset = y * vertical.kernelSize;
    let o = y * stride;
    for (let x = 0; x < stride; x += 4, o += 4) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < count; k++) {
        const w = vertical.weights[weightOffset + k];
        const p = (first + k) * stride + x;
        r += temp[p] * w;
        g += temp[p + 1] * w;
        b += temp[p + 2] * w;
        a += temp[p + 3] * w;
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = a;
    }
  }

  if (transparent) unpremultiply(out);
  return out;
}
