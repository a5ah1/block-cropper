# Block Cropper

A single-page image crop tool for AI work. Output sizes always land on a block grid
(8, 16, 32, 64 or 128 pixels), and everything runs in the browser.

Use it at <https://a5ah1.github.io/block-cropper/>.

## Crop modes

- **Free:** set width and height in whole blocks.
- **Keep aspect:** pick a ratio, and the size follows the target area.
- **Keep area:** pick a megapixel target, then trade width for height.
- **Preset:** pick a list of sizes for a model or format, then one of its sizes. The block size
  follows the preset, so every listed size stays on the grid.

| Preset | Sizes | Source |
| --- | --- | --- |
| Qwen Image 2.1 | 2048×2048, 2400×1792, 1792×2400, 2528×1696, 1696×2528, 2752×1536, 1536×2752 | The model's README |
| MiniMax H3 (768p) | 768×768, 1024×768, 768×1024, 1152×768, 768×1152, 1344×768, 768×1344, 1536×672 | 1344×768 is the trained size. The rest are worked out from the stated rules: a 768 short edge, multiples of 32 and at most 1,032,192 pixels. They match the best quality sizes in Runpod's H3 templates |
| Standard video | 720p, 1080p, 1440p and 4K at 16:9, landscape and portrait | Standard frame sizes, on 8 px blocks because 1080 isn't a multiple of 16 |

Presets live in `SIZE_PRESETS` in `js/core.js`.

## Run it

The app uses JavaScript modules, which browsers won't load from `file://`, so serve the folder:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Test it

```sh
node --test
```

There are no dependencies and no build step.

## Your data

Images are never uploaded. So a refresh doesn't lose your work, each tab keeps its settings in
`sessionStorage`, and the browser keeps up to 3 recent image files of up to 50 MB each in IndexedDB.
Saved images are deleted after a day, the next time the app opens. **Start over** clears the current
tab, and **Clear all saved data** removes everything saved at that address.

Images can be up to 16384 pixels per side and 200 megapixels.

## License

MIT. See [LICENSE](LICENSE).
