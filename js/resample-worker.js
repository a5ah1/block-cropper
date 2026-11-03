import { resampleRGBA } from './lanczos.js';

self.onmessage = ({ data }) => {
  try {
    const pixels = new Uint8ClampedArray(data.buffer);
    const out = resampleRGBA(pixels, data.sw, data.sh, data.box, data.dw, data.dh);
    self.postMessage({ buffer: out.buffer }, [out.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
