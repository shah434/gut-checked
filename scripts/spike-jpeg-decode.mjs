// ============================================
// spike-jpeg-decode.mjs — S0 (spec step 0): prove a JPEG -> RGBA decode runs
// in a Worker-like JS environment (no DOM, no worker_threads, no OffscreenCanvas)
// and that a variance-of-Laplacian blur score is computable from the pixels.
//
//   node scripts/spike-jpeg-decode.mjs path/to/photo.jpg [more.jpg ...]
//
// Why jpeg-js and not @jsquash/jpeg: @jsquash routes through `new Worker` in
// browser runtimes and a worker_threads pool in Node — neither exists in
// Cloudflare Workers. jpeg-js is pure JavaScript (no wasm, no runtime-specific
// APIs), so it is the only candidate that is *guaranteed* to run there. This
// script measures the cost of that guarantee: decode time at WhatsApp-ish
// resolutions, plus the extra CPU of a downsampled Laplacian.
// ============================================
import { readFile } from 'node:fs/promises';
import { decode } from 'jpeg-js';

// 3x3 Laplacian — the standard focus metric. Computed on a downsampled
// grayscale so the blur score does not cost a full-res pass.
function laplacianVariance(rgba, width, height, maxDim = 256) {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const w = Math.max(2, Math.round(width * scale));
  const h = Math.max(2, Math.round(height * scale));
  const gray = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const sy = Math.min(height - 1, Math.floor(y / scale));
      const i = (sy * width + sx) * 4;
      gray[y * w + x] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    }
  }

  let sum = 0;
  let sumSq = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i]
        - gray[i - 1] - gray[i + 1]
        - gray[i - w] - gray[i + w];
      sum += lap;
      sumSq += lap * lap;
    }
  }
  const n = (h - 2) * (w - 2);
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

for (const file of process.argv.slice(2)) {
  const bytes = new Uint8Array(await readFile(file));
  const t0 = performance.now();
  let raw;
  try {
    raw = decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512 });
  } catch (err) {
    console.log(`${file}: DECODE FAILED — ${err.message}`);
    continue;
  }
  const decodeMs = performance.now() - t0;
  const { width, height, data } = raw;

  const t1 = performance.now();
  const blur = laplacianVariance(data, width, height);
  const blurMs = performance.now() - t1;

  console.log(
    `${file}\n  ${width}x${height}  ${(bytes.length / 1024).toFixed(0)}KB in  ` +
    `decode ${decodeMs.toFixed(0)}ms + laplacian ${blurMs.toFixed(0)}ms\n` +
    `  laplacianVariance = ${blur.toFixed(1)}  (higher = sharper; deep blur ~ <200)`
  );
}
