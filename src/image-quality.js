// ============================================
// image-quality.js — pixel-level helpers for the scan pipeline (spec: C1 blur
// telemetry, A2 barcode crop+enhance). All functions are pure and fail-open.
//
// WHY jpeg-js and not a wasm decoder: @jsquash/jpeg routes through `new
// Worker` in browsers and a worker_threads pool in Node — neither exists in
// Cloudflare Workers. jpeg-js is pure JavaScript (no wasm, no runtime-specific
// APIs), so it is the only JPEG decode that is *guaranteed* to run there. The
// cost of that guarantee is CPU: measured 64-140ms at 239px-1280px, ~200-450ms
// at WhatsApp's ~1600px size (scripts/spike-jpeg-decode.mjs, S0 2026-08-20).
//
// THAT CPU COST IS WHY C1 IS TELEMETRY-ONLY AND WHY THE SCORE IS COMPUTED OFF
// THE REPLY PATH: scan-history.js runs blurScoreFromBase64 inside its own
// fire-and-forget waitUntil task, never on the hot path. A synchronous decode
// in identifyImage's Promise.all would block the event loop for the whole
// decode (~200-450ms) — the one thing this module must never do.
// ============================================

import { decode } from 'jpeg-js';

// Refuse to decode beyond this (7680x4320 = 33MP; a phone photo sent via
// WhatsApp is ~1600px = ~3MP). Bounds worst-case CPU on a pathological upload.
const MAX_RESOLUTION_MP = 40;

// The REAL CPU bound (see decodeJpegToRgba's comment, 2026-08-20 incident):
// jpeg-js decode must never exceed ~150ms, so refuse any image above ~1.5MP
// (≈1225px long edge). Larger images get null — no blur score, no crop rescue.
// Raise only after measuring real scan cpuTime headroom in the tail.
const MAX_DECODE_PIXELS = 1_500_000;

// Decodes a base64 JPEG to { data, width, height } (RGBA, Uint8ClampedArray),
// or null on ANY failure. Never throws — a decode failure means "no score",
// not "broken scan" (same contract as decodeBarcode in barcode-decode.js).
//
// CPU BOUND (2026-08-20, live incident): jpeg-js is pure-JS and its cost scales
// with pixels — measured 141ms @1MP, 357ms @4.2MP, ~1.4s @16MP. A Workers
// invocation died at cpuTime=2020ms on a phone photo that passed through this
// function (the A2 crop rescue), because waitUntil tasks count against the same
// invocation budget. So EVERY decode path here first reads the JPEG header
// (jpegDimensions, cheap — no pixel decode) and refuses anything over
// MAX_DECODE_PIXELS: the gate, not the budget, is what makes CPU bounded.
// Images over the budget get null (no crop rescue, no blur score) — the scan
// proceeds exactly as it did before these features existed.
export function decodeJpegToRgba(base64) {
  if (typeof base64 !== 'string' || !base64) return null;
  const bytes = base64ToBytes(base64);
  if (!bytes) return null;
  try {
    const dims = jpegDimensionsFromBytes(bytes);
    if (!dims) return null; // not a JPEG (or no SOF marker) — jpeg-js would fail anyway
    if (dims.width * dims.height > MAX_DECODE_PIXELS) return null; // CPU bound
    const raw = decode(bytes, {
      useTArray: true,
      maxMemoryUsageInMB: 512,
      maxResolutionInMP: MAX_RESOLUTION_MP,
    });
    if (!raw || !raw.data || !raw.width || !raw.height) return null;
    return {
      data: new Uint8ClampedArray(raw.data),
      width: raw.width,
      height: raw.height,
    };
  } catch {
    return null;
  }
}

// ── JPEG header parsing (cheap dimension gate — no pixel decode) ───────────
function base64ToBytes(base64) {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

// Reads width/height straight out of a JPEG SOF marker (0xC0-0xCF, excluding
// DHT 0xC4 / JPG 0xC8 / DAC 0xCC). Costs ~1-20ms (atob + scan) regardless of
// image size — the whole point is to avoid the expensive decode.
export function jpegDimensions(base64) {
  const bytes = base64ToBytes(base64);
  if (!bytes) return null;
  return jpegDimensionsFromBytes(bytes);
}

function jpegDimensionsFromBytes(bytes) {
  if (!bytes || bytes.length < 4) return null;
  try {
    for (let i = 0; i + 9 < bytes.length; i++) {
      if (bytes[i] === 0xff && bytes[i + 1] >= 0xc0 && bytes[i + 1] <= 0xcf
          && bytes[i + 1] !== 0xc4 && bytes[i + 1] !== 0xc8 && bytes[i + 1] !== 0xcc) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        if (width > 0 && height > 0) return { width, height };
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Variance of the 3x3 Laplacian — the standard focus/sharpness metric.
// Computed on a downsampled grayscale so the score never costs a full-res pass.
// Higher = sharper. Measured separation (S0 spike): sharp photo ~16k,
// 9x9-box-blurred same photo ~0.7k — roughly a 25x margin. Pure and testable.
export function laplacianVariance(data, width, height, maxDim = 256) {
  if (!data || !width || !height) return null;
  try {
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const w = Math.max(3, Math.round(width * scale));
    const h = Math.max(3, Math.round(height * scale));
    const gray = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(width - 1, Math.floor(x / scale));
        const sy = Math.min(height - 1, Math.floor(y / scale));
        const i = (sy * width + sx) * 4;
        gray[y * w + x] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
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
    if (n <= 0) return null;
    const mean = sum / n;
    return sumSq / n - mean * mean;
  } catch {
    return null;
  }
}

// The blur telemetry score: a number (higher = sharper), or null when the
// image is not decodable JPEG. NEVER throws — callers on any path must be able
// to treat it as a best-effort signal.
export function blurScoreFromBase64(base64) {
  const img = decodeJpegToRgba(base64);
  if (!img) return null;
  return laplacianVariance(img.data, img.width, img.height);
}

// ── A2: crop + enhance a barcode region ────────────────────────────────────
// Normalizes a model-reported bounding box into clamped 0..1 {x,y,w,h}, or
// null when it is not a plausible box. The model's bbox is approximate, so the
// caller expands it by a margin before cropping (a tight crop cuts the quiet
// zone the decoder needs).
export function normalizeBbox(bbox) {
  if (!bbox || typeof bbox !== 'object') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  let { x, y, w, h } = bbox;
  x = num(x); y = num(y); w = num(w); h = num(h);
  if ([x, y, w, h].some(Number.isNaN)) return null;
  if (w <= 0 || h <= 0) return null;
  // Clamp the top-left into [0,1] and the box into the frame.
  x = Math.max(0, Math.min(1, x));
  y = Math.max(0, Math.min(1, y));
  w = Math.min(1 - x, w);
  h = Math.min(1 - y, h);
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

// Decodes, crops the bbox region (with margin), upscales 2x (bilinear) and
// sharpens (unsharp mask) — returning an ImageData-shaped { data, width,
// height } ready for zxing-wasm readBarcodes. Returns null on ANY failure.
export function cropAndEnhance(base64, bbox, { margin = 0.2, upscale = 2, sharpen = true } = {}) {
  const box = normalizeBbox(bbox);
  if (!box) return null;
  const img = decodeJpegToRgba(base64);
  if (!img) return null;
  try {
    const { data, width, height } = img;
    // Expand by a fraction of the box's own size, clamped to the frame.
    const x0 = Math.max(0, Math.floor((box.x - box.w * margin) * width));
    const y0 = Math.max(0, Math.floor((box.y - box.h * margin) * height));
    const x1 = Math.min(width, Math.ceil((box.x + box.w + box.w * margin) * width));
    const y1 = Math.min(height, Math.ceil((box.y + box.h + box.h * margin) * height));
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;

    let out = crop(data, width, height, x0, y0, x1, y1);
    if (upscale > 1) out = bilinearUpscale(out.data, out.width, out.height, upscale);
    if (sharpen) out.data = unsharpMask(out.data, out.width, out.height);
    return out;
  } catch {
    return null;
  }
}

function crop(data, width, height, x0, y0, x1, y1) {
  const cw = x1 - x0;
  const ch = y1 - y0;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const sy = y0 + y;
    for (let x = 0; x < cw; x++) {
      const si = (sy * width + (x0 + x)) * 4;
      const di = (y * cw + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return { data: out, width: cw, height: ch };
}

function bilinearUpscale(data, w, h, factor) {
  const W = w * factor;
  const H = h * factor;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const gy = (y + 0.5) / factor - 0.5;
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(gy)));
    const y1 = Math.max(0, Math.min(h - 1, y0 + 1));
    const fy = gy - y0;
    for (let x = 0; x < W; x++) {
      const gx = (x + 0.5) / factor - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(gx)));
      const x1 = Math.max(0, Math.min(w - 1, x0 + 1));
      const fx = gx - x0;
      const oi = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = data[(y0 * w + x0) * 4 + c];
        const p10 = data[(y0 * w + x1) * 4 + c];
        const p01 = data[(y1 * w + x0) * 4 + c];
        const p11 = data[(y1 * w + x1) * 4 + c];
        out[oi + c] =
          p00 * (1 - fx) * (1 - fy)
          + p10 * fx * (1 - fy)
          + p01 * (1 - fx) * fy
          + p11 * fx * fy;
      }
    }
  }
  return { data: out, width: W, height: H };
}

function unsharpMask(data, w, h, amount = 0.8) {
  const blurred = boxBlur3(data, w, h);
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      out[i + c] = Math.max(0, Math.min(255,
        data[i + c] + amount * (data[i + c] - blurred[i + c])));
    }
    out[i + 3] = data[i + 3];
  }
  return out;
}

function boxBlur3(data, w, h) {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const oi = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const sum =
          data[(y * w + x) * 4 + c]
          + data[((y - 1) * w + x) * 4 + c]
          + data[((y + 1) * w + x) * 4 + c]
          + data[(y * w + x - 1) * 4 + c]
          + data[(y * w + x + 1) * 4 + c]
          + data[((y - 1) * w + x - 1) * 4 + c]
          + data[((y - 1) * w + x + 1) * 4 + c]
          + data[((y + 1) * w + x - 1) * 4 + c]
          + data[((y + 1) * w + x + 1) * 4 + c];
        out[oi + c] = sum / 9;
      }
      out[oi + 3] = data[oi + 3];
    }
  }
  return out;
}
