import {
  BLOCK_SIZES, MAX_IMAGE_PIXELS, SIZE_PRESETS, findSizePreset, nearestPresetSize, presetSizeForEdge, MAX_IMAGE_SIDE, MAX_SAVED_BYTES, MAX_SIDE, center, createCrop,
  describeAspect, edgeAnchor, edgeDragLength, exactLimits, fitInside, imageIsTooLarge, isExact, maxZoom, minZoom, moveTo, nearestAspectSize, nearestSizeIndex,
  isLosslessWebp, normalize, outputImageRect, resizeEdgeFree, scaleFromCorner, selectionSize, setExact, setOutput,
  setOutputHoldFraming, setZoom, showWholeImage, sizesForArea, snapPosition, snapToBlock,
} from './core.js';
import {
  answerImageUseQueries, clearSession, deleteAllImages, deleteImage, imageInUseElsewhere, listImages,
  loadImage, newImageId, pruneImages, readSession, saveImage, writeSession,
} from './storage.js';

const $ = (id) => document.getElementById(id);

const RATIOS = [[1, 1], [5, 4], [4, 3], [3, 2], [16, 9], [21, 9]];
const MP_PRESETS = [0.25, 0.5, 1, 1.5, 2, 4];
const MP_MIN = 0.05;
const MP_MAX = 16;

const HINT_COMMON = 'Drag a corner or scroll to rescale. Hold Shift while moving the crop to keep it straight. Ctrl+scroll zooms the view and Space+drag pans it. Arrow keys move the crop by 1 pixel, or 10 with Shift.';
const HINTS = {
  free: `Drag an edge to add or remove blocks. ${HINT_COMMON}`,
  aspect: `Drag an edge to change size at this aspect ratio. ${HINT_COMMON}`,
  area: `Drag an edge to trade width for height at about the same area. ${HINT_COMMON}`,
  preset: `Drag an edge to step through the preset’s sizes. ${HINT_COMMON}`,
};
const SNAP_REACH = 10; // Screen pixels within which the crop snaps to an image edge.
const VIEW_STEP = 1.5;
const VIEW_MAX = 32;
const PREVIEW_MAX_HEIGHT = 168;
const JPEG_QUALITY = 0.95;

const DEFAULT_SETTINGS = {
  block: 32,
  mode: 'free',
  ratio: 1,
  targetArea: 1024 * 1024,
  preset: SIZE_PRESETS[0].id,
  background: '#000000',
  showGrid: false,
  snap: false,
  transparent: false,
  format: 'image/png',
  crop: { outW: 1024, outH: 1024, allowOutside: false },
};

const state = {
  bitmap: null,
  name: 'image',
  imageId: null,
  restoring: true,
  // The crop from before a refresh, reapplied if its image is opened again and wasn't saved.
  pendingCrop: null,
  crop: createCrop(1024, 1024, 1024, 1024),
  block: 32,
  mode: 'free',
  ratio: 1,
  targetArea: 1024 * 1024,
  preset: SIZE_PRESETS[0].id,
  view: { ox: 0, oy: 0, k: 1 },
  viewCenter: { x: 0, y: 0 },
  viewAuto: true,
  spaceHeld: false,
  focusRing: false,
  background: '#000000',
  drag: null,
  hover: null,
  busy: false,
};

const stage = $('stage');
const base = $('base');
const overlay = $('overlay');
const preview = $('preview');

// Counts image loads. Anything async that started under an older count has been replaced.
let loadToken = 0;

/* ---------- Size changes, per mode ---------- */

function applySizeForRatio() {
  const { w, h } = nearestAspectSize(state.ratio, state.targetArea, state.block);
  state.crop = setOutputHoldFraming(state.crop, w, h);
}

const currentSizes = () => sizesForArea(state.targetArea, state.block);

function applySizeForArea() {
  const sizes = currentSizes();
  const { w, h } = sizes[nearestSizeIndex(sizes, state.ratio)];
  state.crop = setOutputHoldFraming(state.crop, w, h);
}

function applyTarget() {
  if (state.mode === 'aspect') applySizeForRatio();
  else if (state.mode === 'preset') applyPresetSize();
  else applySizeForArea();
}

const currentPreset = () => findSizePreset(state.preset) ?? SIZE_PRESETS[0];

/** Sets a preset size, keeping the framing. */
function setPresetSize(size) {
  state.ratio = size.w / size.h;
  state.targetArea = size.w * size.h;
  state.crop = setOutputHoldFraming(state.crop, size.w, size.h);
}

/** Picks the preset size nearest the current shape, using the preset's block size. */
function applyPresetSize() {
  const preset = currentPreset();
  state.block = preset.block;
  setPresetSize(nearestPresetSize(preset.sizes, state.ratio, state.targetArea));
}

function setPreset(id) {
  if (!findSizePreset(id)) return;
  state.preset = id;
  applyPresetSize();
  render();
}

function setRatio(ratio) {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return;
  state.ratio = ratio;
  applyTarget();
  render();
}

function setTargetMp(mp) {
  if (!(mp > 0) || !Number.isFinite(mp)) return;
  state.targetArea = mp * 1e6;
  applyTarget();
  render();
}

function setBlock(block) {
  state.block = block;
  const { crop } = state;
  if (state.mode === 'free') {
    let w = snapToBlock(crop.outW, block);
    let h = snapToBlock(crop.outH, block);
    // Rounding up past the image would quietly lose exact pixels, so stay within it instead.
    const limits = isExact(crop) && !crop.allowOutside ? exactLimits(crop, block) : null;
    if (limits) {
      w = Math.min(w, limits.maxW);
      h = Math.min(h, limits.maxH);
    }
    state.crop = setOutput(crop, w, h);
  } else {
    applyTarget();
  }
  render();
}

function setMode(mode) {
  state.mode = mode;
  const { outW, outH } = state.crop;
  state.ratio = outW / outH;
  state.targetArea = outW * outH;
  if (mode === 'preset') applyPresetSize();
  render();
}

function setFreeSize(w, h) {
  state.crop = setOutput(state.crop, snapToBlock(w, state.block), snapToBlock(h, state.block));
  render();
}

function swapSides() {
  const { outW, outH } = state.crop;
  if (state.mode === 'preset') {
    // Not every model lists the swapped size (MiniMax H3 has 21:9 but no 9:21), so take the nearest.
    setPresetSize(nearestPresetSize(currentPreset().sizes, outH / outW, outW * outH));
    render();
    return;
  }
  state.ratio = outH / outW;
  state.crop = setOutputHoldFraming(state.crop, outH, outW);
  render();
}

function snapToExact() {
  // Past-edge crops can pad instead of shrinking, so any output size works at exact pixels.
  const limits = state.crop.allowOutside
    ? { maxW: Infinity, maxH: Infinity }
    : exactLimits(state.crop, state.block);
  if (!limits) {
    setStatus(`This image is smaller than one ${state.block}px block, so it can't be shown at exact pixels.`, true);
    return;
  }
  const { maxW, maxH } = limits;
  let w = state.crop.outW;
  let h = state.crop.outH;
  if (w > maxW || h > maxH) {
    // The output is bigger than the image, so it has to shrink. Each mode shrinks by its own rule.
    if (state.mode === 'aspect') {
      ({ w, h } = nearestAspectSize(state.ratio, Math.min(state.targetArea, maxW * maxH), state.block, maxW, maxH));
    } else if (state.mode === 'area') {
      const sizes = sizesForArea(Math.min(state.targetArea, maxW * maxH), state.block, maxW, maxH);
      ({ w, h } = sizes[nearestSizeIndex(sizes, state.ratio)]);
    } else if (state.mode === 'preset') {
      // Shrinking would leave the preset's list, so say so rather than pick an unlisted size.
      setStatus(`This image is too small for ${w} × ${h} at exact pixels. Pick a smaller size, or turn on Crop past image edges.`, true);
      return;
    } else {
      w = Math.min(w, maxW);
      h = Math.min(h, maxH);
    }
    state.targetArea = w * h;
    if (state.mode === 'free') state.ratio = w / h;
    setStatus(`Output reduced to ${w} × ${h} to fit this image at exact pixels.`);
  }
  state.crop = setExact(state.crop, w, h);
  render();
}

/* ---------- Canvas geometry ---------- */

function sizeCanvas(canvas, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** The view that shows the whole image, plus room for past-edge crops when those are on. */
function fittedView() {
  const c = state.crop;
  let left = 0;
  let top = 0;
  let right = c.imgW;
  let bottom = c.imgH;
  if (c.allowOutside) {
    const { w, h } = selectionSize(c);
    left = Math.min(-c.imgW * 0.1, c.x);
    top = Math.min(-c.imgH * 0.1, c.y);
    right = Math.max(c.imgW * 1.1, c.x + w);
    bottom = Math.max(c.imgH * 1.1, c.y + h);
  }
  const margin = 22;
  // A very small window leaves no room inside the margins, but the scale must stay positive.
  const roomW = Math.max(1, stage.clientWidth - margin * 2);
  const roomH = Math.max(1, stage.clientHeight - margin * 2);
  return {
    k: Math.min(roomW / (right - left), roomH / (bottom - top)),
    x: (left + right) / 2,
    y: (top + bottom) / 2,
  };
}

function placeView(k, x, y) {
  state.viewCenter = { x, y };
  state.view = {
    k,
    ox: stage.clientWidth / 2 - x * k,
    oy: stage.clientHeight / 2 - y * k,
  };
}

let sharpenTimer = 0;
/** Redraws the image quickly, then at full quality once the view stops changing. */
function redrawImage() {
  drawImageLayer('low');
  clearTimeout(sharpenTimer);
  sharpenTimer = setTimeout(() => drawImageLayer('high'), 120);
}

/** While the view is automatic, keeps it fitted. It holds still mid-drag so the crop tracks the pointer. */
function syncAutoView() {
  if (!state.viewAuto || state.drag || !state.bitmap) return;
  const { k, x, y } = fittedView();
  const same = Math.abs(k - state.view.k) < 1e-6
    && Math.abs(x - state.viewCenter.x) < 1e-3 && Math.abs(y - state.viewCenter.y) < 1e-3;
  if (same) return;
  placeView(k, x, y);
  redrawImage();
}

function zoomViewAt(k, px, py) {
  const point = toSource(px, py);
  const fitted = fittedView().k;
  const next = Math.min(Math.max(k, fitted * 0.5), Math.max(VIEW_MAX, fitted));
  state.viewAuto = false;
  placeView(next, point.x - (px - stage.clientWidth / 2) / next, point.y - (py - stage.clientHeight / 2) / next);
  redrawImage();
  render();
}

function fitViewNow() {
  state.viewAuto = true;
  syncAutoView();
  render();
}

function layout() {
  const { clientWidth: cw, clientHeight: ch } = stage;
  sizeCanvas(base, cw, ch);
  sizeCanvas(overlay, cw, ch);
  if (!state.bitmap) return;
  if (state.viewAuto) {
    const { k, x, y } = fittedView();
    placeView(k, x, y);
  } else {
    placeView(state.view.k, state.viewCenter.x, state.viewCenter.y);
  }
  drawImageLayer('high');
  drawOverlay();
}

let tileCanvas = null;
function checkerTile() {
  if (tileCanvas) return tileCanvas;
  tileCanvas = document.createElement('canvas');
  tileCanvas.width = tileCanvas.height = 16;
  const ctx = tileCanvas.getContext('2d');
  ctx.fillStyle = '#55575c';
  ctx.fillRect(0, 0, 16, 16);
  ctx.fillStyle = '#3d3f43';
  ctx.fillRect(0, 0, 8, 8);
  ctx.fillRect(8, 8, 8, 8);
  return tileCanvas;
}

/** Whether padding is left transparent in this format. JPEG can't be, so it uses the color. */
const paddingIsTransparent = (type = $('format').value) => $('transparent').checked && type !== 'image/jpeg';

function drawImageLayer(quality) {
  if (!state.bitmap) return;
  const baseCtx = base.getContext('2d');
  const { ox, oy, k } = state.view;
  const { width: iw, height: ih } = state.bitmap;
  baseCtx.clearRect(0, 0, stage.clientWidth, stage.clientHeight);
  // A checkerboard shows through transparent images. Opaque images cover it completely.
  baseCtx.fillStyle = baseCtx.createPattern(checkerTile(), 'repeat');
  baseCtx.fillRect(ox, oy, iw * k, ih * k);
  // Zoomed well in, show individual source pixels rather than a blur.
  baseCtx.imageSmoothingEnabled = k < 2;
  baseCtx.imageSmoothingQuality = quality;
  baseCtx.drawImage(state.bitmap, ox, oy, iw * k, ih * k);
}

const toSource = (px, py) => ({
  x: (px - state.view.ox) / state.view.k,
  y: (py - state.view.oy) / state.view.k,
});

function selectionRect() {
  const { x, y } = state.crop;
  const { w, h } = selectionSize(state.crop);
  const { ox, oy, k } = state.view;
  return { x: ox + x * k, y: oy + y * k, w: w * k, h: h * k };
}

function hitTest(px, py, coarse) {
  const r = selectionRect();
  const reach = coarse ? 20 : 9;
  const nearL = Math.abs(px - r.x) <= reach;
  const nearR = Math.abs(px - (r.x + r.w)) <= reach;
  const nearT = Math.abs(py - r.y) <= reach;
  const nearB = Math.abs(py - (r.y + r.h)) <= reach;
  const withinX = px >= r.x - reach && px <= r.x + r.w + reach;
  const withinY = py >= r.y - reach && py <= r.y + r.h + reach;
  if (nearT && nearL) return 'nw';
  if (nearT && nearR) return 'ne';
  if (nearB && nearL) return 'sw';
  if (nearB && nearR) return 'se';
  if (nearT && withinX) return 'n';
  if (nearB && withinX) return 's';
  if (nearL && withinY) return 'w';
  if (nearR && withinY) return 'e';
  if (px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h) return 'move';
  return null;
}

const CURSORS = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  move: 'move',
};

/* ---------- Overlay drawing ---------- */

function selectionColor() {
  if (isExact(state.crop)) return '#6fd8b4';
  return state.crop.zoom > 1 ? '#f2bb50' : '#ffffff';
}

function drawGrid(ctx, r) {
  const { zoom, outW, outH } = state.crop;
  const cell = (state.block / zoom) * state.view.k;
  // When blocks get too small to see, draw every 2nd, 4th... line instead of a solid wash.
  if (!(cell > 0)) return;
  let step = 1;
  while (cell * step < 8) step *= 2;
  const dpr = window.devicePixelRatio || 1;
  const crisp = (v) => (Math.round(v * dpr) + 0.5) / dpr;

  const path = new Path2D();
  for (let i = step; i * state.block < outW; i += step) {
    const x = crisp(r.x + i * cell);
    path.moveTo(x, r.y);
    path.lineTo(x, r.y + r.h);
  }
  for (let i = step; i * state.block < outH; i += step) {
    const y = crisp(r.y + i * cell);
    path.moveTo(r.x, y);
    path.lineTo(r.x + r.w, y);
  }
  ctx.lineWidth = 1 / dpr;
  // A dark line under a light one keeps the grid visible over both skies and shadows.
  ctx.save();
  ctx.translate(1 / dpr, 1 / dpr);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.stroke(path);
  ctx.restore();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.stroke(path);
}

function strokeHandle(ctx, points, active, color) {
  const path = new Path2D();
  points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.lineWidth = 5;
  ctx.stroke(path);
  ctx.strokeStyle = active ? '#aebcff' : color;
  ctx.lineWidth = 3;
  ctx.stroke(path);
}

function drawHandles(ctx, r, color) {
  const active = state.drag?.hit ?? state.hover;
  const arm = Math.min(16, r.w / 3, r.h / 3);
  const left = r.x;
  const right = r.x + r.w;
  const top = r.y;
  const bottom = r.y + r.h;
  // Corners rescale and edges change block count, so they are shaped differently.
  strokeHandle(ctx, [[left, top + arm], [left, top], [left + arm, top]], active === 'nw', color);
  strokeHandle(ctx, [[right - arm, top], [right, top], [right, top + arm]], active === 'ne', color);
  strokeHandle(ctx, [[left, bottom - arm], [left, bottom], [left + arm, bottom]], active === 'sw', color);
  strokeHandle(ctx, [[right - arm, bottom], [right, bottom], [right, bottom - arm]], active === 'se', color);
  const midX = r.x + r.w / 2;
  const midY = r.y + r.h / 2;
  if (r.w > 64) {
    strokeHandle(ctx, [[midX - 11, top], [midX + 11, top]], active === 'n', color);
    strokeHandle(ctx, [[midX - 11, bottom], [midX + 11, bottom]], active === 's', color);
  }
  if (r.h > 64) {
    strokeHandle(ctx, [[left, midY - 11], [left, midY + 11]], active === 'w', color);
    strokeHandle(ctx, [[right, midY - 11], [right, midY + 11]], active === 'e', color);
  }
}

function drawSizeTag(ctx, r, color) {
  const text = `${state.crop.outW} × ${state.crop.outH}`;
  ctx.font = '600 13px system-ui, sans-serif';
  const width = ctx.measureText(text).width + 14;
  const height = 22;
  const stageW = stage.clientWidth;
  const x = Math.max(4, Math.min(r.x, stageW - width - 4));
  const y = r.y - height - 5 >= 2 ? r.y - height - 5 : r.y + 6;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.86)';
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 3);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 7, y + height / 2 + 0.5);
}

function drawOverlay() {
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, stage.clientWidth, stage.clientHeight);
  if (!state.bitmap) return;
  const r = selectionRect();
  const { ox, oy, k } = state.view;
  const color = selectionColor();

  const imageW = state.crop.imgW * k;
  const imageH = state.crop.imgH * k;

  // Dim only the image, so a selection hanging past its edge doesn't get dimmed too.
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, imageW, imageH);
  ctx.clip();
  ctx.fillStyle = 'rgba(16, 17, 19, 0.72)';
  ctx.beginPath();
  ctx.rect(ox, oy, imageW, imageH);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fill('evenodd');
  ctx.restore();

  if (state.crop.allowOutside) {
    // The part of the selection past the image shows the padding colour it will export with.
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = paddingIsTransparent() ? ctx.createPattern(checkerTile(), 'repeat') : state.background;
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.rect(ox, oy, imageW, imageH);
    ctx.fill('evenodd');
    ctx.restore();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.strokeRect(ox, oy, imageW, imageH);
  }

  if ($('show-grid').checked) drawGrid(ctx, r);

  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.strokeRect(r.x, r.y, r.w, r.h);

  if (state.focusRing) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#aebcff';
    ctx.strokeRect(r.x - 5, r.y - 5, r.w + 10, r.h + 10);
  }

  drawHandles(ctx, r, color);
  drawSizeTag(ctx, r, color);
}

function drawPreview() {
  if (!state.bitmap) return;
  const { outW, outH } = state.crop;
  const k = Math.min(preview.parentElement.clientWidth / outW, PREVIEW_MAX_HEIGHT / outH);
  const cssW = Math.max(1, Math.round(outW * k));
  const cssH = Math.max(1, Math.round(outH * k));
  preview.style.width = `${cssW}px`;
  preview.style.height = `${cssH}px`;
  const ctx = sizeCanvas(preview, cssW, cssH);
  ctx.imageSmoothingQuality = 'high';
  const rect = outputImageRect(state.crop);
  if ((!rect || rect.padded) && !paddingIsTransparent()) {
    ctx.fillStyle = state.background;
    ctx.fillRect(0, 0, cssW, cssH);
  }
  if (rect) {
    const { box: b, dx, dy, dw, dh } = rect;
    if (rect.padded) ctx.clearRect(dx * k, dy * k, dw * k, dh * k);
    ctx.drawImage(state.bitmap, b.x, b.y, b.w, b.h, dx * k, dy * k, dw * k, dh * k);
  }
}

/* ---------- Panel ---------- */

function setInput(el, value) {
  if (document.activeElement !== el) el.value = value;
}

const formatMp = (area) => (area / 1e6).toFixed(2);

function scaleDescription(c) {
  if (isExact(c)) return { kind: 'exact', text: 'Exact pixels, with no resampling.' };
  const pct = c.zoom * 100;
  if (c.zoom > 1) return { kind: 'up', text: `Upscaling ${c.zoom.toFixed(2)}× with Lanczos.` };
  return { kind: 'down', text: `Downscaling to ${pct.toFixed(pct < 10 ? 1 : 0)}% with Lanczos.` };
}

const zoomRange = (c) => {
  const min = minZoom(c);
  return { min, max: Math.max(maxZoom(c), min * 1.0001) };
};
const zoomToSlider = (c) => {
  const { min, max } = zoomRange(c);
  return Math.round((Math.log(c.zoom / min) / Math.log(max / min)) * 1000);
};
const sliderToZoom = (c, t) => {
  const { min, max } = zoomRange(c);
  const zoom = min * (max / min) ** (t / 1000);
  return Math.abs(zoom - 1) < 0.012 && min <= 1 ? 1 : zoom;
};
const mpToSlider = (mp) => Math.round((Math.log(mp / MP_MIN) / Math.log(MP_MAX / MP_MIN)) * 1000);
const sliderToMp = (t) => MP_MIN * (MP_MAX / MP_MIN) ** (t / 1000);

function syncPressed(container, isOn) {
  for (const el of container.children) el.setAttribute('aria-pressed', String(isOn(el)));
}

function renderPanel() {
  const c = state.crop;
  const hasImage = Boolean(state.bitmap);
  const { block, mode } = state;

  $('out-w').textContent = c.outW;
  $('out-h').textContent = c.outH;
  $('r-blocks').textContent = `${c.outW / block} × ${c.outH / block}`;
  $('r-mp').textContent = formatMp(c.outW * c.outH);
  const aspect = describeAspect(c.outW, c.outH);
  $('r-aspect').innerHTML = aspect.near
    ? `${aspect.label} <small>near ${aspect.near}</small>`
    : aspect.label;

  const blockSelect = $('block-select');
  blockSelect.value = String(block);
  // Preset sizes are only whole blocks at the preset's own block size.
  blockSelect.disabled = mode === 'preset';
  $('block-note').hidden = mode !== 'preset';
  $('block-note').textContent = `Set to ${block} px to fit the ${currentPreset().name} sizes.`;
  $('mode-select').value = mode;

  $('free-controls').hidden = mode !== 'free';
  $('ratio-controls').hidden = mode === 'free' || mode === 'preset';
  $('area-controls').hidden = mode === 'free' || mode === 'preset';
  $('preset-controls').hidden = mode !== 'preset';
  $('bucket-row').hidden = mode !== 'area';
  $('hint').textContent = hasImage ? HINTS[mode] : '';

  setInput($('w-input'), c.outW);
  setInput($('h-input'), c.outH);
  $('w-input').step = block;
  $('h-input').step = block;

  if (mode === 'preset') {
    const preset = currentPreset();
    if ($('preset-select').value !== preset.id) $('preset-select').value = preset.id;
    if ($('preset-chips').dataset.preset !== preset.id) buildPresetChips(preset);
    syncPressed($('preset-chips'), (el) => Number(el.dataset.w) === c.outW && Number(el.dataset.h) === c.outH);
    $('preset-note').textContent = preset.note;
  } else if (mode !== 'free') {
    const a = document.activeElement;
    if (a !== $('ratio-a') && a !== $('ratio-b')) {
      const r = state.ratio;
      const preset = RATIOS.flatMap(([p, q]) => [[p, q], [q, p]]).find(([p, q]) => Math.abs(p / q - r) < 1e-3);
      $('ratio-a').value = preset ? preset[0] : Number(r.toFixed(3));
      $('ratio-b').value = preset ? preset[1] : 1;
    }
    // Preset labels follow the crop's orientation, so a portrait crop offers 9:16 rather than 16:9.
    const portrait = state.ratio < 1;
    for (const el of $('ratio-chips').children) {
      if (!el.dataset.p) continue;
      const [p, q] = [Number(el.dataset.p), Number(el.dataset.q)];
      el.textContent = portrait ? `${q}:${p}` : `${p}:${q}`;
      const ratio = portrait ? q / p : p / q;
      el.setAttribute('aria-pressed', String(Math.abs(ratio - state.ratio) < 1e-3));
    }
    const mp = state.targetArea / 1e6;
    setInput($('mp-input'), Number(mp.toFixed(2)));
    setInput($('mp-slider'), mpToSlider(mp));
    syncPressed($('mp-chips'), (el) => Math.abs(Number(el.dataset.mp) - mp) < 0.005);
  }
  if (mode === 'area') {
    const sizes = currentSizes();
    const bucket = $('bucket');
    bucket.max = sizes.length - 1;
    const index = sizes.findIndex((s) => s.w === c.outW && s.h === c.outH);
    bucket.value = index >= 0 ? index : nearestSizeIndex(sizes, c.outW / c.outH);
    $('bucket-count').textContent = `${sizes.length} ${sizes.length === 1 ? 'size' : 'sizes'}`;
  }

  setInput($('x-input'), c.x);
  setInput($('y-input'), c.y);
  $('zoom-value').textContent = `${(c.zoom * 100).toFixed(c.zoom < 0.1 ? 1 : 0)}%`;
  setInput($('zoom'), zoomToSlider(c));

  const description = scaleDescription(c);
  const stateEl = $('scale-state');
  stateEl.textContent = hasImage ? description.text : '';
  stateEl.className = `scale-state ${description.kind}`;
  const shown = (v) => (Math.abs(v - Math.round(v)) < 0.05 ? Math.round(v) : v.toFixed(1));
  const rect = outputImageRect(c);
  const padded = !rect || rect.padded;
  const padding = !padded ? '' : paddingIsTransparent()
    ? ' The rest is left transparent.'
    : ' The rest is filled with the background color.';
  const used = rect ? rect.box : { w: 0, h: 0 };
  $('source-note').textContent = hasImage
    ? `Uses ${shown(used.w)} × ${shown(used.h)} of the ${c.imgW} × ${c.imgH} source.${padding}`
    : '';

  $('outside-options').hidden = !c.allowOutside;
  $('preview-section').hidden = !hasImage;
  $('background').disabled = paddingIsTransparent();
  $('jpeg-note').hidden = !($('transparent').checked && $('format').value === 'image/jpeg');
  $('view-value').textContent = `${Math.round(state.view.k * 100)}%`;
  for (const id of ['view-in', 'view-out', 'view-fit']) $(id).disabled = !hasImage;
  $('view-fit').disabled = !hasImage || state.viewAuto;

  const exact = $('exact');
  exact.setAttribute('aria-pressed', String(isExact(c) && hasImage));

  for (const id of ['x-input', 'y-input', 'center', 'zoom', 'fit', 'exact']) $(id).disabled = !hasImage;
  $('download').disabled = !hasImage || state.busy;
  $('copy').disabled = !hasImage || state.busy;
  $('empty').hidden = hasImage || state.restoring;

}

let frame = 0;
function render() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    syncAutoView();
    saveSessionSoon();
    renderPanel();
    drawOverlay();
    drawPreview();
  });
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

/* ---------- Pointer and keyboard ---------- */

function pointerPosition(event) {
  const rect = overlay.getBoundingClientRect();
  return { px: event.clientX - rect.left, py: event.clientY - rect.top };
}

function dragEdge(drag, point) {
  const { start, hit } = drag;
  const { block, mode } = state;
  if (mode === 'free') return resizeEdgeFree(start, hit, point, block);
  const limitW = start.allowOutside ? MAX_SIDE : start.imgW * start.zoom;
  const limitH = start.allowOutside ? MAX_SIDE : start.imgH * start.zoom;

  const horizontal = hit === 'e' || hit === 'w';
  const length = Math.max(block, edgeDragLength(start, hit, point));
  if (mode === 'aspect') {
    const area = horizontal ? (length * length) / state.ratio : length * length * state.ratio;
    const { w, h } = nearestAspectSize(state.ratio, area, block, limitW, limitH);
    state.targetArea = w * h;
    return setOutput(start, w, h, edgeAnchor(hit));
  }
  if (mode === 'preset') {
    const pick = presetSizeForEdge(currentPreset().sizes, start, horizontal, length);
    state.ratio = pick.w / pick.h;
    state.targetArea = pick.w * pick.h;
    return setOutput(start, pick.w, pick.h, edgeAnchor(hit));
  }
  // Keep area: the dragged side picks the size, and the other side moves to compensate.
  const sizes = sizesForArea(state.targetArea, block);
  const pick = sizes.reduce((best, s) => {
    const distance = (o) => Math.abs((horizontal ? o.w : o.h) - length);
    return distance(s) < distance(best) ? s : best;
  });
  state.ratio = pick.w / pick.h;
  return setOutput(start, pick.w, pick.h, edgeAnchor(hit));
}

overlay.addEventListener('pointerdown', (event) => {
  if (!state.bitmap || (event.button !== 0 && event.button !== 1)) return;
  const { px, py } = pointerPosition(event);
  const hit = hitTest(px, py, event.pointerType === 'touch');
  // Space or the middle button always pan. A plain drag off the crop pans once the view is zoomed.
  const pan = event.button === 1 || state.spaceHeld || (!hit && !state.viewAuto);
  if (!pan && !hit) return;
  overlay.setPointerCapture(event.pointerId);
  overlay.focus({ preventScroll: true });
  event.preventDefault();
  if (pan) {
    state.drag = { hit: 'pan', px, py, center: state.viewCenter };
    overlay.style.cursor = 'grabbing';
    return;
  }
  state.drag = { hit, start: state.crop, from: toSource(px, py) };
});

overlay.addEventListener('pointermove', (event) => {
  if (!state.bitmap) return;
  const { px, py } = pointerPosition(event);
  const { drag } = state;
  if (!drag) {
    const hit = hitTest(px, py, event.pointerType === 'touch');
    overlay.style.cursor = idleCursor(hit);
    if (hit !== state.hover) {
      state.hover = hit;
      render();
    }
    return;
  }
  if (drag.hit === 'pan') {
    state.viewAuto = false;
    const { k } = state.view;
    placeView(k, drag.center.x - (px - drag.px) / k, drag.center.y - (py - drag.py) / k);
    redrawImage();
    render();
    return;
  }
  const point = toSource(px, py);
  const snap = $('snap-edges').checked ? SNAP_REACH / state.view.k : 0;
  if (drag.hit === 'move') {
    let dx = point.x - drag.from.x;
    let dy = point.y - drag.from.y;
    let sides = 'nsew';
    if (event.shiftKey) {
      // Shift keeps the move on whichever axis has been dragged further. Snapping follows the
      // same axis, so it can't pull the crop off the line.
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      if (horizontal) dy = 0;
      else dx = 0;
      sides = horizontal ? 'ew' : 'ns';
    }
    state.crop = snapPosition(moveTo(drag.start, drag.start.x + dx, drag.start.y + dy), snap, sides);
  } else if (drag.hit.length === 2) {
    state.crop = scaleFromCorner(drag.start, drag.hit, point, snap);
  } else {
    state.crop = snapPosition(dragEdge(drag, point), snap, drag.hit);
  }
  render();
});

function idleCursor(hit) {
  if (state.spaceHeld) return 'grab';
  return CURSORS[hit] ?? (state.viewAuto ? 'default' : 'grab');
}

function endDrag() {
  if (!state.drag) return;
  state.drag = null;
  render();
}
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);

overlay.addEventListener('wheel', (event) => {
  if (!state.bitmap) return;
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) {
    // Ctrl+scroll, and also trackpad pinches, which browsers report the same way.
    const { px, py } = pointerPosition(event);
    zoomViewAt(state.view.k * Math.exp(-event.deltaY * 0.006), px, py);
    return;
  }
  const c = state.crop;
  const next = c.zoom * Math.exp(-event.deltaY * 0.0012);
  // Scrolling past 100% stops on it once, so exact pixels are reachable. The next scroll moves on.
  const fits = c.allowOutside || (c.outW <= c.imgW && c.outH <= c.imgH);
  const crossed = (c.zoom - 1) * (next - 1) < 0 && fits;
  state.crop = setZoom(c, crossed ? 1 : next);
  render();
}, { passive: false });

// Tabbing to the stage rings the crop, so keyboard users can see where focus is. Mouse and other
// key use show nothing, as the crop's own movement is feedback enough.
let tabPressed = false;
window.addEventListener('keydown', (event) => { tabPressed = event.key === 'Tab'; }, true);
window.addEventListener('pointerdown', () => {
  tabPressed = false;
  state.focusRing = false;
  render();
}, true);
overlay.addEventListener('focus', () => { state.focusRing = tabPressed; render(); });
overlay.addEventListener('blur', () => { state.focusRing = false; render(); });

// Space pans only when focus isn't on a control, where it has its own meaning.
const spaceIsFree = () => {
  const el = document.activeElement;
  return !el || el === document.body || el === overlay;
};
window.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || !state.bitmap || !spaceIsFree()) return;
  event.preventDefault();
  state.spaceHeld = true;
  if (!state.drag) overlay.style.cursor = 'grab';
});
window.addEventListener('keyup', (event) => {
  if (event.code !== 'Space') return;
  state.spaceHeld = false;
  if (!state.drag) overlay.style.cursor = idleCursor(state.hover);
});
window.addEventListener('blur', () => { state.spaceHeld = false; });

overlay.addEventListener('keydown', (event) => {
  if (!state.bitmap) return;
  const step = event.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  state.crop = moveTo(state.crop, state.crop.x + move[0], state.crop.y + move[1]);
  render();
});

/* ---------- Loading images ---------- */

/** Reads an image's dimensions, which browsers can do without fully decoding it. */
function readDimensions(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('unreadable'));
    };
    image.src = url;
  });
}

function showImage(bitmap, name) {
  state.drag = null; // A drag in progress belongs to the previous image.
  state.bitmap?.close();
  state.bitmap = bitmap;
  state.name = name;
  renderPanel(); // The stage's size depends on the hint text being in place.
  layout();
  render();
}

// Storage changes run one at a time, so a slow save can't finish after whatever replaced it.
let storageQueue = Promise.resolve();
function queueStorage(work) {
  const run = storageQueue.then(work);
  storageQueue = run.catch(() => {});
  return run;
}

async function releaseImage(id) {
  if (id && !(await imageInUseElsewhere(id))) await deleteImage(id);
}

/** Saves a newly opened image for refreshes, in place of the tab's previous one. Returns a note, if any. */
function saveOpenedImage(file, previousId, token) {
  return queueStorage(async () => {
    let note = '';
    try {
      if (file.size > MAX_SAVED_BYTES) {
        note = 'This image is over 50 MB, so it will need opening again after a refresh.';
      } else if (token === loadToken) {
        const id = newImageId();
        await saveImage(id, file);
        // If another image was opened during the save, this one is no longer wanted.
        if (token === loadToken) state.imageId = id;
        else await deleteImage(id);
      }
      await releaseImage(previousId);
      await pruneImages(state.imageId);
    } catch {
      note = "This browser couldn't save the image, so it will need opening again after a refresh.";
    }
    if (token === loadToken) saveSessionNow();
    refreshStorageNote();
    return note;
  });
}

async function loadFile(file) {
  if (!file) return;
  const token = ++loadToken;
  const label = file.name || 'that file';
  const unreadable = `Couldn't read ${label} as an image. Try a JPEG, PNG, WebP or AVIF file.`;
  const refuse = (width, height) => setStatus(
    `${label} is ${width} × ${height}. The limit is ${MAX_IMAGE_SIDE} pixels per side and ${MAX_IMAGE_PIXELS / 1e6} megapixels.`,
    true,
  );

  let bitmap;
  try {
    // Checked before decoding, as decoding an enormous image is what could crash the tab.
    const { width, height } = await readDimensions(file);
    if (token !== loadToken) return;
    if (imageIsTooLarge(width, height)) {
      refuse(width, height);
      return;
    }
    bitmap = await createImageBitmap(file);
  } catch {
    if (token === loadToken) setStatus(unreadable, true);
    return;
  }
  if (token !== loadToken) {
    bitmap.close();
    return;
  }

  const { outW, outH, allowOutside } = state.crop;
  const pending = state.pendingCrop;
  const resumes = pending && pending.imgW === bitmap.width && pending.imgH === bitmap.height
    && pending.outW === outW && pending.outH === outH;
  state.crop = resumes
    ? normalize({ ...pending, allowOutside })
    : createCrop(bitmap.width, bitmap.height, outW, outH, allowOutside);
  state.pendingCrop = null;
  state.viewAuto = true;
  setStatus('');
  // Cleared now, so a refresh during the save can't pair this crop with the previous image.
  const previousId = state.imageId;
  state.imageId = null;
  showImage(bitmap, (file.name || 'pasted-image').replace(/\.[^.]+$/, ''));
  const note = await saveOpenedImage(file, previousId, token);
  if (note && token === loadToken) setStatus(note);
}

/* ---------- Saved state ---------- */

function sessionSnapshot() {
  const { imgW, imgH, outW, outH, zoom, x, y, allowOutside } = state.crop;
  return {
    block: state.block,
    mode: state.mode,
    ratio: state.ratio,
    targetArea: state.targetArea,
    preset: state.preset,
    background: state.background,
    showGrid: $('show-grid').checked,
    snap: $('snap-edges').checked,
    transparent: $('transparent').checked,
    format: $('format').value,
    crop: { imgW, imgH, outW, outH, zoom, x, y, allowOutside },
    view: state.viewAuto ? null : { k: state.view.k, x: state.viewCenter.x, y: state.viewCenter.y },
    imageId: state.imageId,
    name: state.name,
  };
}

let saveTimer = 0;
function saveSessionNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  // Nothing is stored until there's an image, so Clear all saved data stays cleared.
  if (state.bitmap) writeSession(sessionSnapshot());
}

function saveSessionSoon() {
  if (!saveTimer && state.bitmap) saveTimer = setTimeout(saveSessionNow, 150);
}

window.addEventListener('pagehide', saveSessionNow);

/** Sets every setting, in the state and on the controls. */
function applySettings(settings) {
  state.block = settings.block;
  state.mode = settings.mode;
  state.ratio = settings.ratio;
  state.targetArea = settings.targetArea;
  state.preset = findSizePreset(settings.preset) ? settings.preset : SIZE_PRESETS[0].id;
  state.background = settings.background;
  $('background').value = settings.background;
  $('show-grid').checked = settings.showGrid;
  $('snap-edges').checked = settings.snap;
  $('transparent').checked = settings.transparent;
  $('allow-outside').checked = settings.crop.allowOutside;
  $('format').value = settings.format;
  // A placeholder until there's an image, so the panel can show the output size.
  state.crop = createCrop(1024, 1024, settings.crop.outW, settings.crop.outH, settings.crop.allowOutside);
}

function isUsableSession(saved) {
  const crop = saved?.crop;
  return Boolean(crop) && BLOCK_SIZES.includes(saved.block) && ['free', 'aspect', 'area', 'preset'].includes(saved.mode)
    && [crop.imgW, crop.imgH, crop.outW, crop.outH, crop.zoom, crop.x, crop.y].every(Number.isFinite)
    && saved.ratio > 0 && saved.targetArea > 0;
}

async function restoreSession() {
  const token = ++loadToken;
  const saved = readSession();
  if (isUsableSession(saved)) {
    applySettings(saved);
    state.pendingCrop = saved.crop;
    state.name = saved.name;
    state.imageId = saved.imageId ?? null;
    let bitmap = null;
    try {
      const record = saved.imageId ? await loadImage(saved.imageId) : null;
      if (record) bitmap = await createImageBitmap(record.blob);
    } catch {
      bitmap = null;
    }
    if (token !== loadToken) {
      // An image opened during the restore takes priority.
      bitmap?.close();
    } else if (bitmap) {
      state.pendingCrop = null;
      state.crop = normalize({ ...saved.crop, imgW: bitmap.width, imgH: bitmap.height });
      if (saved.view) {
        state.viewAuto = false;
        placeView(saved.view.k, saved.view.x, saved.view.y);
      }
      state.restoring = false;
      showImage(bitmap, saved.name);
    } else {
      state.imageId = null;
      setStatus(`Open ${saved.name} again to continue where you left off.`);
    }
  }
  state.restoring = false;
  render();
  try {
    await pruneImages(state.imageId);
  } catch {
    // Saved data is a convenience, so failing to tidy it never gets in the way.
  }
  refreshStorageNote();
}

async function refreshStorageNote() {
  const note = $('storage-note');
  try {
    const images = await listImages();
    const bytes = images.reduce((total, image) => total + image.size, 0);
    const count = images.length === 1 ? '1 image' : `${images.length} images`;
    note.textContent = images.length
      ? `${count} saved, ${(bytes / 1e6).toFixed(1)} MB.`
      : 'No images saved.';
  } catch {
    note.textContent = "This browser isn't allowing saved images.";
  }
}

/** Empties this tab, returning every setting to its default. */
function startOver() {
  loadToken += 1; // Any image still loading must not appear after this.
  state.drag = null;
  clearSession();
  clearTimeout(saveTimer);
  saveTimer = 0;
  state.bitmap?.close();
  state.bitmap = null;
  state.imageId = null;
  state.pendingCrop = null;
  state.name = 'image';
  state.viewAuto = true;
  state.view = { ox: 0, oy: 0, k: 1 };
  state.hover = null;
  overlay.style.cursor = 'default';
  applySettings(DEFAULT_SETTINGS);
  renderPanel();
  layout();
  render();
}

/** Destructive buttons ask for a second click. Moving away or waiting cancels. */
function confirmOnSecondClick(button, confirmLabel, action) {
  const label = button.textContent;
  let timer = 0;
  const disarm = () => {
    clearTimeout(timer);
    button.textContent = label;
    button.classList.remove('armed');
  };
  button.addEventListener('click', () => {
    if (!button.classList.contains('armed')) {
      button.textContent = confirmLabel;
      button.classList.add('armed');
      timer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    action();
  });
  button.addEventListener('blur', disarm);
}

confirmOnSecondClick($('start-over'), 'Confirm?', async () => {
  const id = state.imageId;
  startOver();
  setStatus('Started over.');
  try {
    await queueStorage(() => releaseImage(id));
  } catch {
    // It will be removed by the age and count limits instead.
  }
  refreshStorageNote();
});

confirmOnSecondClick($('clear-data'), 'Click to delete everything', async () => {
  startOver();
  try {
    await queueStorage(deleteAllImages);
    setStatus('Cleared all saved data.');
  } catch {
    setStatus("This browser couldn't clear the saved images. Clear this site's data in its settings instead.", true);
  }
  refreshStorageNote();
});

function firstImage(files) {
  return [...files].find((f) => f.type.startsWith('image/')) ?? files[0];
}

document.querySelectorAll('[data-open]').forEach((el) => {
  el.addEventListener('click', () => $('file').click());
});

$('file').addEventListener('change', (event) => {
  loadFile(event.target.files[0]);
  event.target.value = '';
});

window.addEventListener('dragover', (event) => {
  event.preventDefault();
  stage.classList.add('dropping');
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) stage.classList.remove('dropping');
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  stage.classList.remove('dropping');
  if (event.dataTransfer.files.length) loadFile(firstImage(event.dataTransfer.files));
});
window.addEventListener('paste', (event) => {
  const files = event.clipboardData?.files;
  if (files?.length) loadFile(firstImage(files));
});

/* ---------- Export ---------- */

let worker = null;

function resampleInWorker(message) {
  return new Promise((resolve, reject) => {
    if (!worker) worker = new Worker(new URL('./resample-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.buffer));
    // A worker that failed to load or crashed won't recover, so the next export starts a new one.
    const fail = () => {
      worker?.terminate();
      worker = null;
      reject(new Error("the resampler couldn't run. Check your connection and try again."));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage(message, [message.buffer]);
  });
}

async function renderOutput(type) {
  const c = state.crop;
  const canvas = document.createElement('canvas');
  canvas.width = c.outW;
  canvas.height = c.outH;
  const ctx = canvas.getContext('2d');

  const rect = outputImageRect(c);
  if ((!rect || rect.padded) && !paddingIsTransparent(type)) {
    ctx.fillStyle = state.background;
    ctx.fillRect(0, 0, c.outW, c.outH);
  }
  if (!rect) return canvas;
  const { box, dx, dy, dw, dh } = rect;

  if (isExact(c)) {
    // Clearing first keeps a transparent image's transparency when it sits on padding.
    ctx.clearRect(dx, dy, dw, dh);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(state.bitmap, box.x, box.y, dw, dh, dx, dy, dw, dh);
    return canvas;
  }

  // Read only the image region plus enough surrounding pixels for the kernel.
  const pad = Math.ceil(3 * Math.max(1, 1 / c.zoom)) + 2;
  const sx = Math.max(0, Math.floor(box.x - pad));
  const sy = Math.max(0, Math.floor(box.y - pad));
  const sw = Math.min(c.imgW, Math.ceil(box.x + box.w + pad)) - sx;
  const sh = Math.min(c.imgH, Math.ceil(box.y + box.h + pad)) - sy;
  const source = document.createElement('canvas');
  source.width = sw;
  source.height = sh;
  const sourceCtx = source.getContext('2d', { willReadFrequently: true });
  sourceCtx.drawImage(state.bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  const { data } = sourceCtx.getImageData(0, 0, sw, sh);

  const buffer = await resampleInWorker({
    buffer: data.buffer, sw, sh,
    box: { x: box.x - sx, y: box.y - sy, w: box.w, h: box.h },
    dw, dh,
  });
  ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer), dw, dh), dx, dy);
  return canvas;
}

function encode(canvas, type, quality) {
  let source = canvas;
  if (type === 'image/jpeg') {
    // JPEG has no transparency, so any transparent areas become white rather than black.
    source = document.createElement('canvas');
    source.width = canvas.width;
    source.height = canvas.height;
    const ctx = source.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, source.width, source.height);
    ctx.drawImage(canvas, 0, 0);
  }
  return new Promise((resolve, reject) => {
    source.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not encode the image.'))), type, quality);
  });
}

async function runExport(label, action) {
  if (state.busy) return;
  state.busy = true;
  setStatus(`${label}…`);
  renderPanel();
  try {
    setStatus(await action());
  } catch (error) {
    setStatus(`${label} failed: ${error.message}`, true);
  } finally {
    state.busy = false;
    renderPanel();
  }
}

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

$('download').addEventListener('click', () => runExport('Rendering', async () => {
  const type = $('format').value;
  // Chromium only writes lossless WebP at a quality of exactly 1. PNG ignores this.
  const quality = type === 'image/jpeg' ? JPEG_QUALITY : 1;
  const { outW, outH } = state.crop;
  const baseName = state.name; // Another image may be opened while this one renders.
  const blob = await encode(await renderOutput(type), type, quality);
  if (blob.type === 'image/webp' && !isLosslessWebp(new Uint8Array(await blob.arrayBuffer()))) {
    throw new Error("this browser only writes lossy WebP, so nothing was saved. Use PNG for a lossless file.");
  }
  const name = `${baseName}_${outW}x${outH}.${EXTENSIONS[blob.type] ?? 'png'}`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  const note = blob.type === type ? '' : ` This browser can't write ${EXTENSIONS[type].toUpperCase()}, so it was saved as PNG.`;
  return `Downloaded ${name}.${note}`;
}));

$('copy').addEventListener('click', () => runExport('Rendering', async () => {
  if (!navigator.clipboard?.write) {
    throw new Error('browsers only allow copying images on HTTPS or localhost. Use Download instead.');
  }
  const blob = await encode(await renderOutput('image/png'), 'image/png');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return 'Copied as PNG.';
}));

$('format').addEventListener('change', render);
$('snap-edges').addEventListener('change', render);

/* ---------- Control wiring ---------- */

function buildControls() {
  for (const size of BLOCK_SIZES) {
    const option = document.createElement('option');
    option.value = size;
    option.textContent = `${size} px`;
    $('block-select').append(option);
  }
  $('block-select').addEventListener('change', (event) => setBlock(Number(event.target.value)));

  for (const preset of SIZE_PRESETS) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.name;
    $('preset-select').append(option);
  }
  $('preset-select').addEventListener('change', (event) => setPreset(event.target.value));
  for (const [p, q] of RATIOS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${p}:${q}`;
    button.dataset.p = p;
    button.dataset.q = q;
    button.addEventListener('click', () => setRatio(state.ratio < 1 ? q / p : p / q));
    $('ratio-chips').append(button);
  }
  const match = document.createElement('button');
  match.type = 'button';
  match.textContent = 'Image';
  match.title = 'Match the source image’s aspect ratio';
  match.addEventListener('click', () => setRatio(state.crop.imgW / state.crop.imgH));
  $('ratio-chips').append(match);

  for (const mp of MP_PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = mp;
    button.dataset.mp = mp;
    button.addEventListener('click', () => setTargetMp(mp));
    $('mp-chips').append(button);
  }
  const megapixel = document.createElement('button');
  megapixel.type = 'button';
  megapixel.textContent = '1024²';
  megapixel.dataset.mp = (1024 * 1024) / 1e6;
  megapixel.title = '1.05 MP, the area of a 1024 × 1024 image';
  megapixel.addEventListener('click', () => setTargetMp((1024 * 1024) / 1e6));
  $('mp-chips').prepend(megapixel);
}

function buildPresetChips(preset) {
  const chips = $('preset-chips');
  chips.replaceChildren();
  chips.dataset.preset = preset.id;
  for (const size of preset.sizes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${size.label ?? size.ratio} · ${size.w}×${size.h}`;
    button.dataset.w = size.w;
    button.dataset.h = size.h;
    button.addEventListener('click', () => { setPresetSize(size); render(); });
    chips.append(button);
  }
}

$('mode-select').addEventListener('change', (event) => setMode(event.target.value));

const stepSize = (dw, dh) => setFreeSize(state.crop.outW + dw * state.block, state.crop.outH + dh * state.block);
$('w-minus').addEventListener('click', () => stepSize(-1, 0));
$('w-plus').addEventListener('click', () => stepSize(1, 0));
$('h-minus').addEventListener('click', () => stepSize(0, -1));
$('h-plus').addEventListener('click', () => stepSize(0, 1));

function commitNumber(el, apply) {
  el.addEventListener('change', () => {
    const value = Number(el.value);
    if (el.value !== '' && Number.isFinite(value)) apply(value);
    el.blur();
    render();
  });
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') el.blur();
  });
}

commitNumber($('w-input'), (v) => setFreeSize(v, state.crop.outH));
commitNumber($('h-input'), (v) => setFreeSize(state.crop.outW, v));
commitNumber($('x-input'), (v) => { state.crop = moveTo(state.crop, v, state.crop.y); });
commitNumber($('y-input'), (v) => { state.crop = moveTo(state.crop, state.crop.x, v); });
commitNumber($('mp-input'), (v) => setTargetMp(Math.min(v, (MAX_SIDE * MAX_SIDE) / 1e6)));

const applyRatioInputs = () => {
  const a = Number($('ratio-a').value);
  const b = Number($('ratio-b').value);
  if (a > 0 && b > 0) setRatio(a / b);
};
$('ratio-a').addEventListener('change', applyRatioInputs);
$('ratio-b').addEventListener('change', applyRatioInputs);

$('mp-slider').addEventListener('input', (event) => setTargetMp(sliderToMp(Number(event.target.value))));

$('bucket').addEventListener('input', (event) => {
  const size = currentSizes()[Number(event.target.value)];
  state.ratio = size.w / size.h;
  state.crop = setOutputHoldFraming(state.crop, size.w, size.h);
  render();
});

$('zoom').addEventListener('input', (event) => {
  state.crop = setZoom(state.crop, sliderToZoom(state.crop, Number(event.target.value)));
  render();
});

$('show-grid').addEventListener('change', render);
$('swap').addEventListener('click', swapSides);
$('center').addEventListener('click', () => { state.crop = center(state.crop); render(); });
$('fit').addEventListener('click', () => { state.crop = fitInside(state.crop); render(); });
$('show-whole').addEventListener('click', () => { state.crop = showWholeImage(state.crop); render(); });
$('allow-outside').addEventListener('change', (event) => {
  state.crop = normalize({ ...state.crop, allowOutside: event.target.checked });
  render();
});
$('transparent').addEventListener('change', render);
$('background').addEventListener('input', (event) => {
  state.background = event.target.value;
  render();
});
const viewCenterPx = () => [stage.clientWidth / 2, stage.clientHeight / 2];
$('view-in').addEventListener('click', () => zoomViewAt(state.view.k * VIEW_STEP, ...viewCenterPx()));
$('view-out').addEventListener('click', () => zoomViewAt(state.view.k / VIEW_STEP, ...viewCenterPx()));
$('view-fit').addEventListener('click', fitViewNow);
$('exact').addEventListener('click', snapToExact);

buildControls();
new ResizeObserver(() => { layout(); render(); }).observe(stage);
applySettings(DEFAULT_SETTINGS);
renderPanel();
answerImageUseQueries(() => state.imageId);
restoreSession();
