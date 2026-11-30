# Block Cropper

A browser-only image crop tool for AI work. Output sizes are always whole multiples of a block size.

## Commands

- Run: `python3 -m http.server 8000`, as browsers won't load JavaScript modules from `file://`.
- Test: `node --test`

## Constraints

- No dependencies and no build step. It deploys to GitHub Pages as plain files.
- The app must also work over plain HTTP, which is not a secure context. That rules out relying on the
  clipboard API.
- Images never leave the browser.

## Layout

- `js/core.js`: pure crop geometry, size selection and limits, with no DOM access. Put logic here so
  it can be tested in Node.
- `js/lanczos.js`, `js/resample-worker.js`: Lanczos3 resampling, run in a worker.
- `js/app.js`: UI, pointer handling and export.

## Behaviour to preserve

- A crop's `zoom` of exactly 1 means exact pixels, and export skips resampling.
- Lanczos output matches Pillow's `Image.LANCZOS` to within ±1 per channel on opaque images. Check
  against Pillow after changing the resampler.
- WebP exports must be lossless. `isLosslessWebp` inspects the encoded file, and nothing is saved if it
  isn't lossless.
- Plain scroll rescales the crop. View zoom and pan must never change the crop.
- Snap to image edges and crop past image edges are off by default, and so is the grid.
- Nothing is saved between page loads, so a refresh starts fresh. Saving settings and images was
  removed as unneeded, so don't add it back without asking.
- Every preset in `SIZE_PRESETS` uses a block size that all its sizes are whole multiples of, and its
  `note` says where the sizes come from. Sizes worked out from a model's rules are labelled as
  derived, not presented as official. Keep the README's preset table in step.

Private, machine-specific notes belong in `CLAUDE.local.md`, which is ignored by git.
