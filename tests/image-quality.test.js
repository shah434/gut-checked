// ============================================
// image-quality.test.js — C1 blur score + A2 crop/enhance helpers (pure logic).
// The jpeg decode itself is verified live on staging (CLAUDE.md convention for
// runtime-dependent code); what is tested here is the math and the fail-open
// contract — a decode failure must yield null, never a throw, because these
// helpers run on paths that must never break a scan.
// ============================================
import { describe, it, expect } from 'vitest';
import { encode } from 'jpeg-js';
import {
  laplacianVariance, blurScoreFromBase64, normalizeBbox, decodeJpegToRgba,
  cropAndEnhance, jpegDimensions,
} from '../src/image-quality.js';

function rgbaGray(width, height, pixelFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = pixelFn(x, y);
      const i = (y * width + x) * 4;
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

// Encodes a synthetic image to a real JPEG's base64 — the only way to exercise
// the decode path deterministically without a photo fixture.
function jpegBase64(width, height, pixelFn, quality = 95) {
  const { data, width: w, height: h } = rgbaGray(width, height, pixelFn);
  const { data: jpegBytes } = encode({ data, width: w, height: h }, quality);
  let binary = '';
  for (let i = 0; i < jpegBytes.length; i += 8192) {
    binary += String.fromCharCode(...jpegBytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

const SHARP = (x, y) => ((x + y) % 2 === 0 ? 0 : 255); // 1px checkerboard
const FLAT = () => 128;

describe('laplacianVariance — the sharpness metric', () => {
  it('is ~0 on a flat field — no edges, no sharpness', () => {
    const { data, width, height } = rgbaGray(128, 128, FLAT);
    expect(laplacianVariance(data, width, height)).toBeLessThan(1);
  });

  it('is large on a 1px checkerboard — maximum edge density', () => {
    const { data, width, height } = rgbaGray(128, 128, SHARP);
    expect(laplacianVariance(data, width, height)).toBeGreaterThan(500);
  });

  it('returns null on missing input, never throws', () => {
    expect(laplacianVariance(null, 10, 10)).toBeNull();
    expect(laplacianVariance(new Uint8ClampedArray(100), 0, 0)).toBeNull();
  });
});

describe('blurScoreFromBase64 — end to end through a real JPEG', () => {
  it('scores a sharp checkerboard JPEG well above a flat one', () => {
    const sharpScore = blurScoreFromBase64(jpegBase64(128, 128, SHARP));
    const flatScore = blurScoreFromBase64(jpegBase64(128, 128, FLAT));
    expect(sharpScore).toBeGreaterThan(500);
    expect(flatScore).toBeLessThan(1);
    expect(sharpScore).toBeGreaterThan(flatScore * 100);
  });

  it('returns null on undecodable input — never throws', () => {
    expect(blurScoreFromBase64('AAAA')).toBeNull();
    expect(blurScoreFromBase64('')).toBeNull();
    expect(blurScoreFromBase64(null)).toBeNull();
    expect(blurScoreFromBase64('not base64 !!!')).toBeNull();
  });
});

describe('decodeJpegToRgba — fail-open decode', () => {
  it('decodes a real JPEG to RGBA with correct dimensions', () => {
    const img = decodeJpegToRgba(jpegBase64(64, 32, FLAT));
    expect(img).not.toBeNull();
    expect(img.width).toBe(64);
    expect(img.height).toBe(32);
    expect(img.data).toHaveLength(64 * 32 * 4);
  });

  it('returns null for garbage/empty input instead of throwing', () => {
    expect(decodeJpegToRgba('AAAA')).toBeNull();
    expect(decodeJpegToRgba('')).toBeNull();
    expect(decodeJpegToRgba(null)).toBeNull();
    expect(decodeJpegToRgba(undefined)).toBeNull();
  });
});

// Crafts a JPEG whose SOF marker declares the given dimensions but whose pixel
// data is garbage — enough for the cheap dimension gate to run (and, when the
// dimensions are small, for the real decode to fail-open).
function sofJpeg(width, height) {
  const b = new Uint8Array(24);
  b[0] = 0xff; b[1] = 0xd8;          // SOI
  b[2] = 0xff; b[3] = 0xc0;          // SOF0
  b[4] = 0x00; b[5] = 0x11;          // length
  b[6] = 0x08;                       // precision
  b[7] = (height >> 8) & 0xff; b[8] = height & 0xff;
  b[9] = (width >> 8) & 0xff; b[10] = width & 0xff;
  b[11] = 0x01;                      // components (rest is garbage)
  let binary = '';
  for (let i = 0; i < b.length; i++) binary += String.fromCharCode(b[i]);
  return btoa(binary);
}

describe('jpegDimensions — cheap header parse (the CPU gate)', () => {
  it('reads width/height out of a SOF marker without decoding pixels', () => {
    expect(jpegDimensions(sofJpeg(2000, 1500))).toEqual({ width: 2000, height: 1500 });
    expect(jpegDimensions(sofJpeg(64, 32))).toEqual({ width: 64, height: 32 });
  });

  it('reads correct dimensions from a real encoded JPEG', () => {
    expect(jpegDimensions(jpegBase64(100, 50, FLAT))).toEqual({ width: 100, height: 50 });
  });

  it('returns null for garbage / non-JPEG input', () => {
    expect(jpegDimensions('AAAA')).toBeNull();
    expect(jpegDimensions('')).toBeNull();
    expect(jpegDimensions(null)).toBeNull();
  });
});

describe('decodeJpegToRgba — dimension gate (2026-08-20 CPU incident)', () => {
  it('REFUSES images over MAX_DECODE_PIXELS before any pixel decode', () => {
    // 2000x1500 = 3MP, well over the ~1.5MP budget — this is what killed the
    // scan live (jpeg-js @12MP ≈ 1.4s CPU on the reply path). Must be null.
    expect(decodeJpegToRgba(sofJpeg(2000, 1500))).toBeNull();
    expect(blurScoreFromBase64(sofJpeg(2000, 1500))).toBeNull();
  });

  it('still allows a real JPEG under the budget', () => {
    expect(decodeJpegToRgba(jpegBase64(128, 128, SHARP))).not.toBeNull();
  });
});

describe('normalizeBbox — A2 coordinate clamping', () => {
  it('passes a valid in-frame box through clamped to 0..1', () => {
    expect(normalizeBbox({ x: 0.1, y: 0.2, w: 0.4, h: 0.3 })).toEqual({ x: 0.1, y: 0.2, w: 0.4, h: 0.3 });
  });

  it('clamps a box that overflows the frame', () => {
    const b = normalizeBbox({ x: 0.8, y: 0.9, w: 0.5, h: 0.5 });
    expect(b.x).toBe(0.8);
    expect(b.y).toBe(0.9);
    expect(b.w).toBeCloseTo(0.2); // 1 - 0.8
    expect(b.h).toBeCloseTo(0.1); // 1 - 0.9
  });

  it('rejects non-object, missing, NaN and non-positive boxes', () => {
    expect(normalizeBbox(null)).toBeNull();
    expect(normalizeBbox({})).toBeNull();
    expect(normalizeBbox({ x: 'a', y: 0, w: 1, h: 1 })).toBeNull();
    expect(normalizeBbox({ x: 0, y: 0, w: 0, h: 1 })).toBeNull();
    expect(normalizeBbox({ x: 0, y: 0, w: 1, h: -1 })).toBeNull();
  });
});

describe('cropAndEnhance — A2 crop + upscale + sharpen', () => {
  const B64 = jpegBase64(100, 100, SHARP);

  it('crops the region and upscales it 2x', () => {
    const img = cropAndEnhance(B64, { x: 0.1, y: 0.1, w: 0.3, h: 0.2 });
    expect(img).not.toBeNull();
    // 0.1..0.4 of 100px = 30px, +20% margin each side => ~42px, then 2x.
    expect(img.width).toBeGreaterThanOrEqual(60);
    expect(img.width).toBeLessThanOrEqual(120);
    expect(img.data).toHaveLength(img.width * img.height * 4);
  });

  it('returns null on an invalid bbox or undecodable image — never throws', () => {
    expect(cropAndEnhance(B64, null)).toBeNull();
    expect(cropAndEnhance('AAAA', { x: 0.1, y: 0.1, w: 0.3, h: 0.2 })).toBeNull();
    expect(cropAndEnhance(null, { x: 0.1, y: 0.1, w: 0.3, h: 0.2 })).toBeNull();
  });
});
