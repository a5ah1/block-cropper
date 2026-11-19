// Pure crop geometry and size selection. No DOM access, so it can be tested in Node.
//
// A crop is { imgW, imgH, outW, outH, zoom, x, y }:
//   outW/outH  output size in pixels, always a multiple of the block size
//   zoom       output pixels per source pixel (1 = exact pixels)
//   x, y       selection origin in whole source pixels
//   allowOutside  whether the selection may extend past the image, padding the output
// The selection covers outW/zoom by outH/zoom source pixels, which may be fractional.

export const BLOCK_SIZES = [8, 16, 32, 64, 128];
export const MAX_SIDE = 8192;

// Limits on images coming in. Decoded images take about 4 bytes per pixel of memory.
export const MAX_IMAGE_SIDE = 16384;
export const MAX_IMAGE_PIXELS = 200e6;

// Limits on images saved for refreshes, which cap storage at 3 x 50 MB per address.
export const MAX_SAVED_BYTES = 50e6;
export const MAX_SAVED_IMAGES = 3;
export const MAX_SAVED_AGE_MS = 24 * 60 * 60 * 1000;

const EPS = 1e-6;
const COMMON_RATIOS = [
  [1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [2, 1], [21, 9],
  [4, 5], [3, 4], [2, 3], [10, 16], [9, 16], [1, 2], [9, 21],
];

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export function snapToBlock(value, block) {
  return clamp(Math.round(value / block), 1, Math.floor(MAX_SIDE / block)) * block;
}

export const selectionSize = (c) => ({ w: c.outW / c.zoom, h: c.outH / c.zoom });
export const fitZoom = (c) => Math.max(c.outW / c.imgW, c.outH / c.imgH);
export const containZoom = (c) => Math.min(c.outW / c.imgW, c.outH / c.imgH);
// These bound what the user can zoom to. A crop's current zoom is always within them, so changing
// the output size never changes the scale, except that an inside-only crop must still fit.
export const minZoom = (c) => (c.allowOutside ? Math.min(containZoom(c) / 2, 1, c.zoom) : fitZoom(c));
export const maxZoom = (c) => Math.max(8, fitZoom(c) * 8, c.zoom);
export const isExact = (c) => c.zoom === 1;

function clampOrigin(origin, size, imgSize, allowOutside) {
  // Past-edge crops must still overlap the image, so the selection can't get lost.
  if (allowOutside) return clamp(Math.round(origin), Math.min(0, Math.ceil(1 - size)), imgSize - 1);
  return clamp(Math.round(origin), 0, Math.max(0, Math.floor(imgSize - size + EPS)));
}

/** Forces a crop to be valid: whole-pixel origins, and inside the image unless allowOutside is set. */
export function normalize(c) {
  const zoom = clamp(c.zoom, minZoom(c), maxZoom(c));
  return {
    ...c,
    zoom,
    x: clampOrigin(c.x, c.outW / zoom, c.imgW, c.allowOutside),
    y: clampOrigin(c.y, c.outH / zoom, c.imgH, c.allowOutside),
  };
}

/** The largest selection for this output size, centred on the image. */
export function createCrop(imgW, imgH, outW, outH, allowOutside = false) {
  const zoom = Math.max(outW / imgW, outH / imgH);
  return normalize({
    imgW, imgH, outW, outH, zoom, allowOutside,
    x: (imgW - outW / zoom) / 2,
    y: (imgH - outH / zoom) / 2,
  });
}

export const moveTo = (c, x, y) => normalize({ ...c, x, y });

export function center(c) {
  const { w, h } = selectionSize(c);
  return normalize({ ...c, x: (c.imgW - w) / 2, y: (c.imgH - h) / 2 });
}

/** Changes zoom around the selection's centre. */
export function setZoom(c, zoom) {
  const old = selectionSize(c);
  const next = normalize({ ...c, zoom: clamp(zoom, minZoom(c), maxZoom(c)) });
  const { w, h } = selectionSize(next);
  return normalize({
    ...next,
    x: c.x + old.w / 2 - w / 2,
    y: c.y + old.h / 2 - h / 2,
  });
}

/** The largest selection that fits inside the image, around the current centre. */
export function fitInside(c) {
  const inside = setZoom({ ...c, allowOutside: false }, fitZoom(c));
  return { ...inside, allowOutside: c.allowOutside };
}

/** Past-edge crops only: the whole image inside the output, centred, with padding around it. */
export function showWholeImage(c) {
  return center(normalize({ ...c, zoom: containZoom(c) }));
}

/**
 * Changes output size at the current zoom, so the selection grows or shrinks on the image.
 * Unless past-edge crops are on, zoom rises if the selection would be larger than the image.
 * anchor.x / anchor.y: 'start' holds the left/top edge, 'end' the right/bottom, 'center' the middle.
 */
export function setOutput(c, outW, outH, anchor = {}) {
  const old = selectionSize(c);
  const zoom = c.allowOutside ? c.zoom : Math.max(c.zoom, outW / c.imgW, outH / c.imgH);
  const w = outW / zoom;
  const h = outH / zoom;
  const place = (origin, oldSize, size, mode = 'center') => {
    if (mode === 'start') return origin;
    if (mode === 'end') return origin + oldSize - size;
    return origin + oldSize / 2 - size / 2;
  };
  return normalize({
    ...c, outW, outH, zoom,
    x: place(c.x, old.w, w, anchor.x),
    y: place(c.y, old.h, h, anchor.y),
  });
}

/**
 * Changes output size while covering about the same source area, around the same centre.
 * This keeps the framing when only the resolution or aspect ratio changes. A crop at exact
 * pixels stays at exact pixels, growing on the image instead, until it no longer fits.
 */
export function setOutputHoldFraming(c, outW, outH) {
  const zoom = isExact(c) ? 1 : c.zoom * Math.sqrt((outW * outH) / (c.outW * c.outH));
  const old = selectionSize(c);
  const next = normalize({ ...c, outW, outH, zoom });
  const { w, h } = selectionSize(next);
  return normalize({
    ...next,
    x: c.x + old.w / 2 - w / 2,
    y: c.y + old.h / 2 - h / 2,
  });
}

/** Where a dragged edge's opposite side is held: returns the anchor for setOutput. */
export function edgeAnchor(edge) {
  return {
    x: edge === 'e' ? 'start' : edge === 'w' ? 'end' : 'center',
    y: edge === 's' ? 'start' : edge === 'n' ? 'end' : 'center',
  };
}

/** The output length an edge drag is asking for, measured from the opposite edge. */
export function edgeDragLength(start, edge, point) {
  const { w, h } = selectionSize(start);
  switch (edge) {
    case 'e': return (point.x - start.x) * start.zoom;
    case 'w': return (start.x + w - point.x) * start.zoom;
    case 's': return (point.y - start.y) * start.zoom;
    default: return (start.y + h - point.y) * start.zoom;
  }
}

/** Free mode: an edge drag adds or removes whole blocks, at a fixed zoom. */
export function resizeEdgeFree(start, edge, point, block) {
  const { w, h } = selectionSize(start);
  const room = start.allowOutside ? Infinity : {
    e: start.imgW - start.x,
    w: start.x + w,
    s: start.imgH - start.y,
    n: start.y + h,
  }[edge];
  const limit = Math.min(Math.floor((room * start.zoom + EPS) / block), Math.floor(MAX_SIDE / block));
  const blocks = clamp(Math.round(edgeDragLength(start, edge, point) / block), 1, Math.max(1, limit));
  const horizontal = edge === 'e' || edge === 'w';
  return setOutput(
    start,
    horizontal ? blocks * block : start.outW,
    horizontal ? start.outH : blocks * block,
    edgeAnchor(edge),
  );
}

/**
 * Pulls the named sides of the selection (any of 'n', 's', 'e', 'w') onto the matching image
 * edges when within `distance` source pixels. This only moves the selection, so block count and
 * scale are kept. Origins are whole pixels, so a fractional selection stops just short of a far
 * edge rather than overhanging it and adding a row of padding.
 */
export function snapPosition(c, distance, sides) {
  if (!(distance > 0)) return c;
  const { w, h } = selectionSize(c);
  let { x, y } = c;
  if (sides.includes('w') && Math.abs(x) < distance) x = 0;
  else if (sides.includes('e') && Math.abs(x + w - c.imgW) < distance) x = Math.floor(c.imgW - w + EPS);
  if (sides.includes('n') && Math.abs(y) < distance) y = 0;
  else if (sides.includes('s') && Math.abs(y + h - c.imgH) < distance) y = Math.floor(c.imgH - h + EPS);
  return normalize({ ...c, x, y });
}

/**
 * A corner drag rescales the selection against the opposite corner. Output size is unchanged.
 * With a snap distance, the dragged corner's sides land exactly on nearby image edges.
 */
export function scaleFromCorner(start, corner, point, snapDistance = 0) {
  const { w, h } = selectionSize(start);
  const west = corner.includes('w');
  const north = corner.includes('n');
  const ax = west ? start.x + w : start.x;
  const ay = north ? start.y + h : start.y;
  const dx = west ? ax - point.x : point.x - ax;
  const dy = north ? ay - point.y : point.y - ay;
  const edgeX = west ? ax : start.imgW - ax;
  const edgeY = north ? ay : start.imgH - ay;
  const roomX = start.allowOutside ? Infinity : edgeX;
  const roomY = start.allowOutside ? Infinity : edgeY;

  const scale = Math.min(Math.max(dx / start.outW, dy / start.outH), roomX / start.outW, roomY / start.outH);
  let zoom = clamp(1 / Math.max(scale, 1e-9), minZoom(start), maxZoom(start));
  // Exact pixels are easy to miss by hand, so nearby drags land on them when they fit.
  if (Math.abs(zoom - 1) < 0.02 && start.outW <= roomX && start.outH <= roomY) zoom = 1;

  if (snapDistance > 0) {
    const gapX = Math.abs(start.outW / zoom - edgeX);
    const gapY = Math.abs(start.outH / zoom - edgeY);
    const useX = gapX < snapDistance && edgeX > 0 && gapX <= gapY;
    const useY = gapY < snapDistance && edgeY > 0 && !useX;
    const snapped = useX ? start.outW / edgeX : useY ? start.outH / edgeY : zoom;
    zoom = clamp(snapped, minZoom(start), maxZoom(start));
  }

  return normalize({
    ...start, zoom,
    x: west ? ax - start.outW / zoom : ax,
    y: north ? ay - start.outH / zoom : ay,
  });
}

/** The largest block-aligned output that can be shown at exact pixels, or null if under one block. */
export function exactLimits(c, block) {
  const maxW = Math.floor(c.imgW / block) * block;
  const maxH = Math.floor(c.imgH / block) * block;
  return maxW && maxH ? { maxW, maxH } : null;
}

/** Sets exact pixels around the current centre. outW/outH must fit inside the image. */
export function setExact(c, outW, outH) {
  const old = selectionSize(c);
  return normalize({
    ...c, outW, outH, zoom: 1,
    x: c.x + old.w / 2 - outW / 2,
    y: c.y + old.h / 2 - outH / 2,
  });
}

/**
 * The part of the output the image covers, in whole output pixels, and the source box that maps
 * onto it. The image keeps a hard edge against the padding, so the background can't bleed in.
 * Returns null if no whole output pixel lands on the image.
 */
export function outputImageRect(c) {
  const left = clamp(Math.ceil(-c.x * c.zoom - EPS), 0, c.outW);
  const right = clamp(Math.floor((c.imgW - c.x) * c.zoom + EPS), 0, c.outW);
  const top = clamp(Math.ceil(-c.y * c.zoom - EPS), 0, c.outH);
  const bottom = clamp(Math.floor((c.imgH - c.y) * c.zoom + EPS), 0, c.outH);
  if (right <= left || bottom <= top) return null;
  return {
    dx: left,
    dy: top,
    dw: right - left,
    dh: bottom - top,
    box: {
      x: c.x + left / c.zoom,
      y: c.y + top / c.zoom,
      w: (right - left) / c.zoom,
      h: (bottom - top) / c.zoom,
    },
    padded: left > 0 || top > 0 || right < c.outW || bottom < c.outH,
  };
}

/**
 * The block-aligned size closest to an aspect ratio and area, weighting ratio accuracy
 * above area accuracy. Exact ratios aren't always possible on a block grid.
 */
export function nearestAspectSize(ratio, targetArea, block, maxW = MAX_SIDE, maxH = MAX_SIDE) {
  const cols = Math.max(1, Math.floor(Math.min(maxW, MAX_SIDE) / block));
  const rows = Math.max(1, Math.floor(Math.min(maxH, MAX_SIDE) / block));
  let best = null;
  let bestScore = Infinity;
  const consider = (j, k) => {
    const w = j * block;
    const h = k * block;
    const score = 10 * Math.abs(Math.log(w / h / ratio)) + Math.abs(Math.log((w * h) / targetArea));
    if (score < bestScore) {
      bestScore = score;
      best = { w, h };
    }
  };
  for (let k = 1; k <= rows; k++) consider(clamp(Math.round(k * ratio), 1, cols), k);
  for (let j = 1; j <= cols; j++) consider(j, clamp(Math.round(j / ratio), 1, rows));
  return best;
}

/**
 * All block-aligned sizes close to a target area, ordered from tallest to widest.
 * Each width gets the height closest to the target, so a 1 MP target at 64px blocks gives
 * 1344x768 like SDXL, but 1536x704 rather than SDXL's further-off 1536x640.
 */
export function sizesForArea(targetArea, block, maxW = MAX_SIDE, maxH = MAX_SIDE, tolerance = 0.1) {
  const cols = Math.max(1, Math.floor(Math.min(maxW, MAX_SIDE) / block));
  const rows = Math.max(1, Math.floor(Math.min(maxH, MAX_SIDE) / block));
  const sizes = [];
  for (let j = 1; j <= cols; j++) {
    const k = Math.round(targetArea / (j * block * block));
    if (k < 1 || k > rows) continue;
    const w = j * block;
    const h = k * block;
    const aspect = w / h;
    if (aspect < 1 / 4 || aspect > 4) continue;
    if (Math.abs((w * h) / targetArea - 1) > tolerance) continue;
    sizes.push({ w, h });
  }
  if (sizes.length === 0) {
    const side = Math.sqrt(targetArea);
    sizes.push({
      w: clamp(Math.round(side / block), 1, cols) * block,
      h: clamp(Math.round(side / block), 1, rows) * block,
    });
  }
  return sizes.sort((a, b) => a.w / a.h - b.w / b.h);
}

export function nearestSizeIndex(sizes, ratio) {
  let best = 0;
  let bestError = Infinity;
  sizes.forEach((s, i) => {
    const error = Math.abs(Math.log(s.w / s.h / ratio));
    if (error < bestError) {
      bestError = error;
      best = i;
    }
  });
  return best;
}

/**
 * Lists of sizes for particular models and formats. Each size is a whole number of the preset's
 * blocks. `ratio` is the shape's usual name, which isn't always exact (1344x768 is 7:4), and an
 * optional `label` replaces it on the button. `note` says where the list comes from, so derived
 * sizes aren't mistaken for official ones.
 */
export const SIZE_PRESETS = [
  {
    id: 'qwen-image-2.1',
    name: 'Qwen Image 2.1',
    block: 32,
    note: 'Recommended sizes from the Qwen-Image-2.1 README.',
    sizes: [
      { ratio: '1:1', w: 2048, h: 2048 },
      { ratio: '4:3', w: 2400, h: 1792 },
      { ratio: '3:4', w: 1792, h: 2400 },
      { ratio: '3:2', w: 2528, h: 1696 },
      { ratio: '2:3', w: 1696, h: 2528 },
      { ratio: '16:9', w: 2752, h: 1536 },
      { ratio: '9:16', w: 1536, h: 2752 },
    ],
  },
  {
    id: 'minimax-h3-768p',
    name: 'MiniMax H3 (768p)',
    block: 32,
    note: '1344 × 768 is the trained size. The rest follow the model’s stated rules: a 768 short '
      + 'edge, multiples of 32 and at most 1,032,192 pixels, which 21:9 has to shrink to fit. They '
      + 'match the best quality sizes in Runpod’s H3 templates.',
    sizes: [
      { ratio: '1:1', w: 768, h: 768 },
      { ratio: '4:3', w: 1024, h: 768 },
      { ratio: '3:4', w: 768, h: 1024 },
      { ratio: '3:2', w: 1152, h: 768 },
      { ratio: '2:3', w: 768, h: 1152 },
      { ratio: '16:9', w: 1344, h: 768 },
      { ratio: '9:16', w: 768, h: 1344 },
      { ratio: '21:9', w: 1536, h: 672 },
    ],
  },
  {
    id: 'video',
    name: 'Standard video',
    block: 8,
    note: 'Standard 16:9 video frames, landscape and portrait. 1080 isn’t a multiple of 16, so these '
      + 'use 8 px blocks.',
    sizes: [
      { ratio: '16:9', label: '720p', w: 1280, h: 720 },
      { ratio: '16:9', label: '1080p', w: 1920, h: 1080 },
      { ratio: '16:9', label: '1440p', w: 2560, h: 1440 },
      { ratio: '16:9', label: '4K', w: 3840, h: 2160 },
      { ratio: '9:16', label: '720p', w: 720, h: 1280 },
      { ratio: '9:16', label: '1080p', w: 1080, h: 1920 },
      { ratio: '9:16', label: '1440p', w: 1440, h: 2560 },
      { ratio: '9:16', label: '4K', w: 2160, h: 3840 },
    ],
  },
];

export const findSizePreset = (id) => SIZE_PRESETS.find((p) => p.id === id) ?? null;

/**
 * The preset size nearest a shape and area. Shape comes first; among sizes of about the best
 * shape (such as all the 16:9 video sizes), the one closest in area wins.
 */
export function nearestPresetSize(sizes, ratio, area) {
  const shapeError = (s) => Math.abs(Math.log(s.w / s.h / ratio));
  const best = Math.min(...sizes.map(shapeError));
  const close = sizes.filter((s) => shapeError(s) <= best + 0.01);
  return close.reduce((a, b) => (
    Math.abs(Math.log((b.w * b.h) / area)) < Math.abs(Math.log((a.w * a.h) / area)) ? b : a
  ));
}

/**
 * Preset mode: the size an edge drag is asking for. Only sizes of the same orientation as the
 * starting size are considered, so dragging a landscape crop's edge doesn't flip it to portrait.
 * Sizes often share a side (most MiniMax H3 sizes are 768 high), so among sizes equally close on
 * the dragged side, the one that changes the other side least wins, and that's the start size if
 * it's in the running.
 */
export function presetSizeForEdge(sizes, start, horizontal, length) {
  const orientation = (s) => Math.sign(s.w - s.h);
  const current = orientation(start);
  const pool = sizes.filter((s) => orientation(s) === current || orientation(s) === 0 || current === 0);
  const dragged = (o) => Math.abs((horizontal ? o.w : o.h) - length);
  const other = (o) => (horizontal ? Math.abs(o.h - start.h) : Math.abs(o.w - start.w));
  return (pool.length ? pool : sizes).reduce((best, s) => {
    const d = dragged(s) - dragged(best);
    return d < 0 || (d === 0 && other(s) < other(best)) ? s : best;
  });
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** A readable ratio such as "7:4" or "1.78:1", plus a nearby common ratio when there is one. */
export function describeAspect(w, h) {
  const d = gcd(w, h);
  const a = w / d;
  const b = h / d;
  const exact = a <= 32 && b <= 32;
  const label = exact ? `${a}:${b}` : `${(w / h).toFixed(2)}:1`;
  const near = COMMON_RATIOS.find(([p, q]) => Math.abs(w / h / (p / q) - 1) < 0.02);
  const nearLabel = near ? `${near[0]}:${near[1]}` : null;
  return { label, near: nearLabel && nearLabel !== label ? nearLabel : null };
}

/**
 * Whether WebP file bytes hold lossless (VP8L) image data rather than lossy (VP8) data.
 * Browsers offer no lossless setting, so the only way to be sure is to read the file itself.
 */
export function isLosslessWebp(bytes) {
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const chunk = tag(at);
    if (chunk === 'VP8L') return true;
    if (chunk === 'VP8 ') return false;
    const size = bytes[at + 4] + bytes[at + 5] * 2 ** 8 + bytes[at + 6] * 2 ** 16 + bytes[at + 7] * 2 ** 24;
    at += 8 + size + (size % 2); // Chunks are padded to an even length.
  }
  return false;
}

export function imageIsTooLarge(width, height) {
  return Math.max(width, height) > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS;
}

/**
 * Which saved images to delete: anything past the age limit, then the oldest beyond the count
 * limit. keepId, the image this tab is using, is never picked. Records are { id, savedAt }.
 */
export function pickImagesToDelete(records, now, keepId) {
  const newestFirst = [...records].sort((a, b) => b.savedAt - a.savedAt);
  const others = newestFirst.filter((r) => r.id !== keepId);
  const room = MAX_SAVED_IMAGES - (others.length === records.length ? 0 : 1);
  return others
    .filter((r, index) => index >= room || now - r.savedAt > MAX_SAVED_AGE_MS)
    .map((r) => r.id);
}
