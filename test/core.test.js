import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_SIZES, MAX_SIDE, SIZE_PRESETS, nearestPresetSize, findSizePreset, presetSizeForEdge, createCrop, describeAspect, exactLimits, fitInside, imageIsTooLarge, isExact, isLosslessWebp,
  moveTo, pickImagesToDelete, nearestAspectSize,
  nearestSizeIndex, normalize, outputImageRect, resizeEdgeFree, scaleFromCorner, selectionSize,
  setExact, setOutput, setOutputHoldFraming, setZoom, showWholeImage, sizesForArea, snapPosition,
  snapToBlock,
} from '../js/core.js';

function assertInsideImage(c) {
  const { w, h } = selectionSize(c);
  assert.ok(c.x >= 0 && c.y >= 0, `origin ${c.x},${c.y}`);
  assert.ok(c.x + w <= c.imgW + 1e-6, `right edge ${c.x + w}`);
  assert.ok(c.y + h <= c.imgH + 1e-6, `bottom edge ${c.y + h}`);
  assert.equal(c.x, Math.round(c.x));
  assert.equal(c.y, Math.round(c.y));
}

test('snapToBlock rounds to the nearest block and never reaches zero', () => {
  assert.equal(snapToBlock(1000, 32), 992);
  assert.equal(snapToBlock(1010, 32), 1024);
  assert.equal(snapToBlock(3, 64), 64);
  assert.equal(snapToBlock(99999, 128), 8192);
});

test('a new crop fills the short side of a large image, centred', () => {
  const c = createCrop(3000, 2000, 1024, 1024);
  assert.equal(selectionSize(c).h, 2000);
  assert.equal(c.x, 500);
  assert.equal(c.y, 0);
  assertInsideImage(c);
});

test('a small image is upscaled to fit the output', () => {
  const c = createCrop(512, 400, 1024, 1024);
  assert.equal(c.zoom, 2.56);
  assertInsideImage(c);
});

test('moves are clamped to the image', () => {
  const c = createCrop(3000, 2000, 1024, 1024);
  assert.equal(moveTo(c, 99999, 5).x, 1000);
  assert.equal(moveTo(c, -50, 5).x, 0);
});

test('free edge drags change whole blocks and hold the opposite edge', () => {
  const start = moveTo(setExact(createCrop(3000, 2000, 1024, 1024), 1024, 1024), 100, 100);
  const grown = resizeEdgeFree(start, 'e', { x: 1100 + 40, y: 500 }, 32);
  assert.equal(grown.outW, 1056);
  assert.equal(grown.x, 100);
  assert.equal(grown.zoom, 1);

  const left = resizeEdgeFree(start, 'w', { x: 300, y: 500 }, 32);
  assert.equal(left.outW % 32, 0);
  assert.equal(left.x + left.outW, 1124);
});

test('free edge drags stop at the image edge and at one block', () => {
  const start = setExact(createCrop(1000, 1000, 512, 512), 512, 512);
  const big = resizeEdgeFree(start, 'e', { x: 5000, y: 0 }, 32);
  assert.ok(big.x + big.outW <= 1000);
  assert.equal(big.zoom, 1);
  const small = resizeEdgeFree(start, 'e', { x: -5000, y: 0 }, 32);
  assert.equal(small.outW, 32);
});

test('corner drags keep output size, hold the opposite corner and stay inside', () => {
  const start = moveTo(setExact(createCrop(3000, 2000, 512, 512), 512, 512), 1000, 800);
  const c = scaleFromCorner(start, 'se', { x: 1000 + 1024, y: 800 + 1024 });
  assert.equal(c.outW, 512);
  assert.equal(c.zoom, 0.5);
  assert.equal(c.x, 1000);
  const huge = scaleFromCorner(start, 'nw', { x: -9999, y: -9999 });
  assertInsideImage(huge);
});

test('corner drags land on exact pixels when close', () => {
  const start = moveTo(createCrop(3000, 2000, 1024, 1024), 500, 0);
  const c = scaleFromCorner(start, 'se', { x: 500 + 1030, y: 1030 });
  assert.ok(isExact(c));
});

test('exact limits floor to whole blocks, and tiny images have none', () => {
  const c = createCrop(800, 600, 1024, 1024);
  assert.deepEqual(exactLimits(c, 32), { maxW: 800, maxH: 576 });
  assert.equal(exactLimits(createCrop(20, 600, 32, 32), 32), null);
});

test('exact crops stay inside the image with whole-pixel dimensions', () => {
  const c = setExact(createCrop(800, 600, 1024, 1024), 800, 576);
  assert.ok(isExact(c));
  assertInsideImage(c);
});

test('setOutput raises zoom only when the output no longer fits', () => {
  const c = setExact(createCrop(1000, 1000, 512, 512), 512, 512);
  assert.equal(setOutput(c, 640, 640).zoom, 1);
  assert.equal(setOutput(c, 2000, 2000).zoom, 2);
});

test('hold-framing covers about the same source area', () => {
  const c = createCrop(4000, 3000, 1024, 1024);
  const before = selectionSize(c);
  const after = selectionSize(setOutputHoldFraming(c, 1344, 768));
  const ratio = (after.w * after.h) / (before.w * before.h);
  assert.ok(Math.abs(ratio - 1) < 0.02, `area ratio ${ratio}`);
});

test('hold-framing keeps exact crops exact while they fit', () => {
  const c = setExact(createCrop(4000, 3000, 1024, 1024), 1024, 1024);
  assert.ok(isExact(setOutputHoldFraming(c, 2048, 2048)));
  assert.ok(!isExact(setOutputHoldFraming(c, 8192, 8192)));
});

test('zooming holds the centre', () => {
  const c = moveTo(setExact(createCrop(4000, 3000, 1024, 1024), 1024, 1024), 1000, 1000);
  const z = setZoom(c, 2);
  assert.equal(z.x, 1000 + 512 - 256);
});

test('nearestAspectSize finds exact sizes and close approximations', () => {
  assert.deepEqual(nearestAspectSize(1, 1024 * 1024, 32), { w: 1024, h: 1024 });
  assert.deepEqual(nearestAspectSize(1, 1024 * 1024, 64), { w: 1024, h: 1024 });
  const wide = nearestAspectSize(16 / 9, 1024 * 1024, 32);
  assert.equal(wide.w % 32, 0);
  assert.equal(wide.h % 32, 0);
  assert.ok(Math.abs(wide.w / wide.h - 16 / 9) < 0.03);
  assert.ok(Math.abs((wide.w * wide.h) / (1024 * 1024) - 1) < 0.1);
});

test('nearestAspectSize respects limits', () => {
  const s = nearestAspectSize(1, 1024 * 1024, 32, 800, 576);
  assert.ok(s.w <= 800 && s.h <= 576);
});

test('area sizes at 1 MP and 64px blocks include common SDXL buckets', () => {
  const sizes = sizesForArea(1024 * 1024, 64);
  for (const [w, h] of [[1024, 1024], [1152, 896], [1216, 832], [1344, 768]]) {
    assert.ok(sizes.some((s) => s.w === w && s.h === h), `${w}x${h}`);
  }
});

test('area sizes are sorted, within tolerance and on the block grid', () => {
  for (const block of [8, 16, 32, 64, 128]) {
    const sizes = sizesForArea(1024 * 1024, block);
    assert.ok(sizes.length > 0);
    sizes.forEach((s, i) => {
      assert.equal(s.w % block, 0);
      assert.equal(s.h % block, 0);
      assert.ok(Math.abs((s.w * s.h) / (1024 * 1024) - 1) <= 0.1);
      if (i) assert.ok(s.w / s.h >= sizes[i - 1].w / sizes[i - 1].h);
    });
  }
});

test('area sizes always return something, even for tiny targets', () => {
  assert.deepEqual(sizesForArea(100, 128), [{ w: 128, h: 128 }]);
});

test('nearestSizeIndex picks the closest aspect', () => {
  const sizes = sizesForArea(1024 * 1024, 64);
  const s = sizes[nearestSizeIndex(sizes, 1)];
  assert.deepEqual(s, { w: 1024, h: 1024 });
});

test('describeAspect reduces ratios and names nearby common ones', () => {
  assert.deepEqual(describeAspect(1024, 1024), { label: '1:1', near: null });
  assert.deepEqual(describeAspect(1344, 768), { label: '7:4', near: '16:9' });
  assert.equal(describeAspect(1312, 736).label, '1.78:1');
  assert.equal(describeAspect(1312, 736).near, '16:9');
});

test('crops stay inside the image unless past-edge crops are on', () => {
  const inside = createCrop(1000, 1000, 512, 512);
  assert.equal(moveTo(inside, -300, 0).x, 0);
  const outside = createCrop(1000, 1000, 512, 512, true);
  assert.equal(moveTo(outside, -300, 0).x, -300);
});

test('past-edge crops always keep some overlap with the image', () => {
  const c = setExact(createCrop(1000, 1000, 512, 512, true), 512, 512);
  assert.equal(moveTo(c, -5000, 0).x, -511);
  assert.equal(moveTo(c, 5000, 0).x, 999);
});

test('past-edge crops can grow past the image at a fixed scale', () => {
  const c = setExact(createCrop(800, 600, 512, 512, true), 512, 512);
  assert.equal(setOutput(c, 1024, 1024).zoom, 1);
  const grown = resizeEdgeFree(c, 'e', { x: 5000, y: 0 }, 32);
  assert.equal(grown.zoom, 1);
  assert.ok(grown.x + grown.outW > 800);
});

test('turning past-edge crops off pulls the selection back inside', () => {
  const on = moveTo(setOutput(setExact(createCrop(800, 600, 512, 512, true), 512, 512), 1024, 1024), -100, -100);
  const off = normalize({ ...on, allowOutside: false });
  assertInsideImage(off);
  assert.ok(off.zoom > 1);
});

test('fit stays inside the image even with past-edge crops on', () => {
  const c = moveTo(createCrop(1000, 800, 512, 512, true), -200, -200);
  const fitted = fitInside(c);
  assertInsideImage(fitted);
  assert.equal(fitted.allowOutside, true);
});

test('show whole image pads a wide image above and below', () => {
  const c = showWholeImage(createCrop(2000, 1000, 1024, 1024, true));
  const rect = outputImageRect(c);
  assert.deepEqual([rect.dx, rect.dw], [0, 1024]);
  assert.deepEqual([rect.dy, rect.dh], [256, 512]);
  assert.ok(rect.padded);
});

test('a crop inside the image covers the whole output with its exact box', () => {
  const c = moveTo(createCrop(3840, 1865, 1152, 832), 629, 0);
  const rect = outputImageRect(c);
  assert.deepEqual([rect.dx, rect.dy, rect.dw, rect.dh], [0, 0, 1152, 832]);
  assert.equal(rect.padded, false);
  assert.equal(rect.box.x, 629);
  assert.ok(Math.abs(rect.box.w - selectionSize(c).w) < 1e-9);
});

test('the image rect never reads outside the image', () => {
  const c = moveTo(setZoom(createCrop(1000, 700, 1024, 1024, true), 0.37), -333, 411);
  const { box } = outputImageRect(c);
  assert.ok(box.x >= 0 && box.y >= 0);
  assert.ok(box.x + box.w <= 1000 + 1e-6);
  assert.ok(box.y + box.h <= 700 + 1e-6);
});

test('position snapping pulls sides onto nearby edges and keeps scale', () => {
  const c = moveTo(setExact(createCrop(2000, 2000, 512, 512), 512, 512), 6, 1480);
  const snapped = snapPosition(c, 10, 'nsew');
  assert.deepEqual([snapped.x, snapped.y], [0, 1488]);
  assert.equal(snapped.zoom, 1);
  assert.deepEqual([snapPosition(c, 2, 'nsew').x, snapPosition(c, 2, 'nsew').y], [6, 1480]);
  assert.equal(snapPosition(c, 0, 'nsew'), c);
});

test('position snapping only affects the named sides', () => {
  const c = moveTo(setExact(createCrop(2000, 2000, 512, 512), 512, 512), 6, 1480);
  const snapped = snapPosition(c, 10, 'e');
  assert.deepEqual([snapped.x, snapped.y], [6, 1480]);
});

test('position snapping never overhangs a far edge with a fractional selection', () => {
  const c = moveTo(setZoom(createCrop(2000, 2000, 512, 512, true), 0.77), 1330, 0);
  const snapped = snapPosition(c, 40, 'e');
  const { w } = selectionSize(snapped);
  assert.ok(snapped.x + w <= 2000);
  assert.ok(2000 - (snapped.x + w) < 1);
  assert.equal(outputImageRect(snapped).padded, false);
});

test('position snapping catches edges past the image too', () => {
  const c = moveTo(setExact(createCrop(1000, 1000, 512, 512, true), 512, 512), 495, 0);
  assert.equal(snapPosition(c, 10, 'nsew').x, 488);
});

test('corner snapping lands a side exactly on the image edge', () => {
  const start = moveTo(setExact(createCrop(2000, 1000, 512, 512), 512, 512), 100, 100);
  const c = scaleFromCorner(start, 'se', { x: 990, y: 900 }, 20);
  assert.ok(Math.abs(c.y + selectionSize(c).h - 1000) < 1e-9);
  assert.equal(c.outW, 512);
  const free = scaleFromCorner(start, 'se', { x: 990, y: 900 });
  assert.ok(c.zoom !== free.zoom);
});

test('corner drags can pass the image edge when past-edge crops are on', () => {
  const start = moveTo(setExact(createCrop(1000, 1000, 512, 512, true), 512, 512), 400, 400);
  const c = scaleFromCorner(start, 'se', { x: 1600, y: 1600 });
  assert.equal(c.x, 400);
  assert.ok(c.x + selectionSize(c).w > 1000);
});

function webpBytes(...chunks) {
  const parts = [];
  for (const [tag, size] of chunks) {
    parts.push(...Buffer.from(tag), size & 255, size >> 8, 0, 0, ...new Array(size + (size % 2)).fill(0));
  }
  return new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...parts]);
}

test('isLosslessWebp recognises lossless files, with or without extended headers', () => {
  assert.equal(isLosslessWebp(webpBytes(['VP8L', 12])), true);
  assert.equal(isLosslessWebp(webpBytes(['VP8X', 10], ['VP8L', 12])), true);
  assert.equal(isLosslessWebp(webpBytes(['VP8X', 10], ['ICCP', 5], ['VP8L', 12])), true);
});

test('isLosslessWebp rejects lossy files, including lossy with an alpha chunk', () => {
  assert.equal(isLosslessWebp(webpBytes(['VP8 ', 12])), false);
  assert.equal(isLosslessWebp(webpBytes(['VP8X', 10], ['ALPH', 7], ['VP8 ', 12])), false);
});

test('isLosslessWebp rejects anything that is not WebP', () => {
  assert.equal(isLosslessWebp(new Uint8Array(40)), false);
  assert.equal(isLosslessWebp(webpBytes(['VP8X', 10])), false);
});

test('image limits allow big images but refuse extreme sides and areas', () => {
  assert.equal(imageIsTooLarge(10000, 4571), false);
  assert.equal(imageIsTooLarge(16384, 12207), false);
  assert.equal(imageIsTooLarge(16385, 64), true);
  assert.equal(imageIsTooLarge(64, 16385), true);
  assert.equal(imageIsTooLarge(15000, 15000), true);
});

const HOUR = 60 * 60 * 1000;
const NOW = 1000 * HOUR;
const saved = (id, hoursAgo) => ({ id, savedAt: NOW - hoursAgo * HOUR });

test('saved images under the limits are all kept', () => {
  assert.deepEqual(pickImagesToDelete([saved('a', 1), saved('b', 2), saved('c', 3)], NOW, 'a'), []);
});

test('the oldest saved images beyond the count limit are deleted', () => {
  const records = [saved('a', 4), saved('b', 1), saved('c', 3), saved('d', 2)];
  assert.deepEqual(pickImagesToDelete(records, NOW, 'b'), ['a']);
  assert.deepEqual(pickImagesToDelete(records, NOW, null), ['a']);
});

test('the image in use counts toward the limit but is never deleted, even if oldest', () => {
  const records = [saved('a', 20), saved('b', 1), saved('c', 2), saved('d', 3)];
  assert.deepEqual(pickImagesToDelete(records, NOW, 'a'), ['d']);
});

test('saved images past the age limit are deleted unless in use', () => {
  const records = [saved('a', 30), saved('b', 25), saved('c', 1)];
  assert.deepEqual(pickImagesToDelete(records, NOW, 'a'), ['b']);
  assert.deepEqual(pickImagesToDelete(records, NOW, null), ['b', 'a']);
});

test('exact pixels hold on past-edge crops when the image is much smaller than the output', () => {
  for (const side of [400, 100, 4]) {
    const c = setExact(createCrop(side, side, 1024, 1024, true), 1024, 1024);
    assert.equal(c.zoom, 1, `${side}px image`);
    assert.ok(isExact(c));
  }
});

test('growing a past-edge crop keeps its scale, however large it gets', () => {
  const start = setExact(createCrop(1000, 1000, 1024, 1024, true), 1024, 1024);
  for (const size of [2048, 3072, 4096]) assert.equal(setOutput(start, size, size).zoom, 1);
  const scaled = setZoom(start, 0.6);
  assert.equal(scaled.zoom, 0.6);
  assert.equal(setOutput(scaled, 4096, 4096).zoom, 0.6);
});

test('growing a past-edge crop holds the dragged edge opposite', () => {
  const start = moveTo(setExact(createCrop(1000, 1000, 1024, 1024, true), 1024, 1024), 100, 100);
  const grown = resizeEdgeFree(start, 'e', { x: 100 + 4096, y: 0 }, 32);
  assert.equal(grown.x, 100);
  assert.equal(grown.outW, 4096);
  assert.equal(grown.zoom, 1);
});

test('user zooming still stops at the past-edge floor', () => {
  const c = createCrop(1000, 1000, 1024, 1024, true);
  assert.ok(Math.abs(setZoom(c, 0.0001).zoom - 1024 / 1000 / 2) < 1e-9 || setZoom(c, 0.0001).zoom === 1);
  assert.ok(setZoom(c, 0.0001).zoom >= 0.5);
});

test('shrinking the output does not change the scale of a very small image', () => {
  const start = moveTo({ ...createCrop(8, 3147, 1664, 512), zoom: 208 }, 0, 100);
  const shrunk = setOutput(start, 128, 512);
  assert.equal(shrunk.zoom, 208);
});

test('a past-edge crop can reach the first pixel when the selection is under one pixel', () => {
  const c = setZoom(createCrop(4, 4, 8, 8, true), 16);
  const moved = moveTo(c, 0, 0);
  assert.deepEqual([moved.x, moved.y], [0, 0]);
});

test('zooming from below the usual past-edge floor can only go up from there', () => {
  const low = setOutput(setZoom(createCrop(1000, 1000, 1024, 1024, true), 0.6), 4096, 4096);
  assert.equal(setZoom(low, 0.1).zoom, 0.6);
  assert.equal(setZoom(low, 0.75).zoom, 0.75);
});

test('turning past-edge crops off still forces the selection to fit', () => {
  const low = setOutput(setZoom(createCrop(1000, 1000, 1024, 1024, true), 0.6), 4096, 4096);
  const off = normalize({ ...low, allowOutside: false });
  assert.equal(off.zoom, 4.096);
  assertInsideImage(off);
});

test('size presets are whole blocks at the preset block size, with unique ids and sizes', () => {
  assert.equal(new Set(SIZE_PRESETS.map((p) => p.id)).size, SIZE_PRESETS.length);
  for (const preset of SIZE_PRESETS) {
    assert.ok(BLOCK_SIZES.includes(preset.block), preset.id);
    assert.ok(preset.note && preset.name, preset.id);
    const seen = new Set();
    for (const { ratio, w, h } of preset.sizes) {
      assert.equal(w % preset.block, 0, `${preset.id} ${w}`);
      assert.equal(h % preset.block, 0, `${preset.id} ${h}`);
      assert.ok(w <= MAX_SIDE && h <= MAX_SIDE);
      const [p, q] = ratio.split(':').map(Number);
      // Ratios are the usual names for the shapes, so they only have to be close.
      assert.ok(Math.abs(Math.log(w / h / (p / q))) < 0.03, `${preset.id} ${ratio} ${w}x${h}`);
      assert.ok(!seen.has(`${w}x${h}`));
      seen.add(`${w}x${h}`);
    }
  }
});

test('Qwen Image 2.1 sizes match its README', () => {
  const sizes = findSizePreset('qwen-image-2.1').sizes.map((s) => `${s.ratio} ${s.w}x${s.h}`);
  assert.deepEqual(sizes, [
    '1:1 2048x2048', '4:3 2400x1792', '3:4 1792x2400', '3:2 2528x1696',
    '2:3 1696x2528', '16:9 2752x1536', '9:16 1536x2752',
  ]);
});

test('MiniMax H3 sizes keep a 768 short edge within its pixel cap', () => {
  for (const { w, h } of findSizePreset('minimax-h3-768p').sizes) {
    assert.ok(w * h <= 1032192, `${w}x${h}`);
    assert.ok(Math.min(w, h) <= 768);
  }
  assert.ok(findSizePreset('minimax-h3-768p').sizes.some((s) => s.w === 1344 && s.h === 768));
  assert.equal(findSizePreset('nope'), null);
});

test('preset edge drags pick the nearest size without flipping orientation', () => {
  const { sizes } = findSizePreset('qwen-image-2.1');
  const wide = { w: 2400, h: 1792 };
  assert.deepEqual(presetSizeForEdge(sizes, wide, true, 2700), sizes[5]); // 16:9
  // A short width would suit 3:4, but that's portrait, so the landscape crop stays landscape.
  assert.deepEqual(presetSizeForEdge(sizes, wide, true, 1700), sizes[0]); // 1:1
  // A square can go either way.
  assert.deepEqual(presetSizeForEdge(sizes, sizes[0], true, 1700), sizes[4]); // 2:3
  assert.deepEqual(presetSizeForEdge(sizes, sizes[0], false, 2700), sizes[6]); // 9:16
});

test('standard video sizes are exact 16:9 frames on 8 px blocks', () => {
  const video = findSizePreset('video');
  assert.equal(video.block, 8);
  for (const { w, h } of video.sizes) assert.equal(Math.max(w, h) * 9, Math.min(w, h) * 16);
  assert.ok(video.sizes.some((s) => s.w === 1920 && s.h === 1080));
});

test('the nearest preset size matches shape first, then area', () => {
  const { sizes } = findSizePreset('video');
  assert.deepEqual(nearestPresetSize(sizes, 16 / 9, 1920 * 1080), { ratio: '16:9', label: '1080p', w: 1920, h: 1080 });
  assert.equal(nearestPresetSize(sizes, 9 / 16, 3e6).w, 1440);
  // A wide shape still beats a closer area.
  const qwen = findSizePreset('qwen-image-2.1').sizes;
  assert.equal(nearestPresetSize(qwen, 16 / 9, 1e6).w, 2752);
});

test('preset edge drags keep the other side when sizes share the dragged side', () => {
  const { sizes } = findSizePreset('minimax-h3-768p');
  const size = (w, h) => sizes.find((s) => s.w === w && s.h === h);
  // Most H3 sizes are 768 on the short side, so a small drag on it must not jump to 768x768.
  for (const length of [740, 768, 800]) {
    assert.equal(presetSizeForEdge(sizes, size(1344, 768), false, length), size(1344, 768));
    assert.equal(presetSizeForEdge(sizes, size(768, 1344), true, length), size(768, 1344));
    assert.equal(presetSizeForEdge(sizes, size(1024, 768), false, length), size(1024, 768));
  }
  // Dragging far enough still reaches the size with a different short side.
  assert.equal(presetSizeForEdge(sizes, size(1344, 768), false, 672), size(1536, 672));
  // The dragged side still decides first.
  assert.equal(presetSizeForEdge(sizes, size(1344, 768), true, 1100), size(1152, 768));
});
