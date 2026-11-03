# Block Cropper

A single-page image crop tool for AI work. Output sizes always land on a block grid
(8, 16, 32, 64 or 128 pixels), and everything runs in the browser.

Use it at <https://a5ah1.github.io/block-cropper/>.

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
