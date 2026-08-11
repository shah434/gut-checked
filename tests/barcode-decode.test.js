// ============================================
// barcode-decode.test.js — the SAFETY logic around the decoder (2026-08-10).
//
// The decode itself is wasm and is verified live on staging (CLAUDE.md:
// network/runtime-dependent code is tested live). What is tested here is
// everything this module decides AROUND that call — above all the ambiguity
// rule, which is the one place a bug would produce a confident WRONG barcode
// rather than a null, and a wrong barcode fetches a different product's
// ingredients onto a safety verdict.
// ============================================
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('zxing-wasm/reader', () => ({
  readBarcodes: vi.fn(),
  prepareZXingModule: vi.fn(),
}));

import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';
import { decodeBarcode } from '../src/barcode-decode.js';

const B64 = 'AAAA'; // stand-in image bytes; the mock never looks at them

beforeEach(() => vi.clearAllMocks());

describe('decodeBarcode — the happy path', () => {
  it('returns the digits of a single decoded symbol', async () => {
    readBarcodes.mockResolvedValue([{ text: '084114901941', format: 'UPCA' }]);
    expect(await decodeBarcode(B64)).toBe('084114901941');
  });

  it('strips any non-digit characters the reader hands back', async () => {
    readBarcodes.mockResolvedValue([{ text: '0 84114 90194 1' }]);
    expect(await decodeBarcode(B64)).toBe('084114901941');
  });

  it('returns an 8-digit EAN-8 as read — what the lookup layer accepts is its own policy', async () => {
    readBarcodes.mockResolvedValue([{ text: '00014892', format: 'EAN8' }]);
    expect(await decodeBarcode(B64)).toBe('00014892');
  });

  it('collapses duplicate reads of the SAME symbol to one answer', async () => {
    // A single barcode can be reported twice (two scan lines agreeing). That
    // is corroboration, not ambiguity, and must not trip the refusal below.
    readBarcodes.mockResolvedValue([{ text: '084114901941' }, { text: '084114901941' }]);
    expect(await decodeBarcode(B64)).toBe('084114901941');
  });
});

describe('decodeBarcode — refuses rather than guesses', () => {
  it('returns null when two DIFFERENT symbols are in frame', async () => {
    // A shelf tag beside the product, or a multipack. Picking one would be the
    // "confidently wrong product" failure this module exists to remove.
    readBarcodes.mockResolvedValue([{ text: '084114901941' }, { text: '028400705769' }]);
    expect(await decodeBarcode(B64)).toBeNull();
  });

  it('returns null when nothing decoded', async () => {
    readBarcodes.mockResolvedValue([]);
    expect(await decodeBarcode(B64)).toBeNull();
  });

  it('returns null when the reader throws — never takes the scan down with it', async () => {
    readBarcodes.mockRejectedValue(new Error('wasm failed to instantiate'));
    expect(await decodeBarcode(B64)).toBeNull();
  });

  it('returns null on empty/missing input without invoking the reader at all', async () => {
    expect(await decodeBarcode(null)).toBeNull();
    expect(await decodeBarcode('')).toBeNull();
    expect(readBarcodes).not.toHaveBeenCalled();
  });

  it('ignores result entries with no usable text rather than throwing', async () => {
    readBarcodes.mockResolvedValue([{ text: null }, {}, { text: '   ' }]);
    expect(await decodeBarcode(B64)).toBeNull();
  });

  it('survives the reader returning a non-array', async () => {
    readBarcodes.mockResolvedValue(undefined);
    expect(await decodeBarcode(B64)).toBeNull();
  });
});

describe('decodeBarcode — reader configuration', () => {
  it('scans only retail 1D formats, and can see a second symbol to detect ambiguity', async () => {
    readBarcodes.mockResolvedValue([{ text: '084114901941' }]);
    await decodeBarcode(B64);
    const opts = readBarcodes.mock.calls[0][1];
    expect(opts.formats).toEqual(['EAN13', 'EAN8', 'UPCA', 'UPCE']);
    // Capping at 1 would make the ambiguity check above unreachable.
    expect(opts.maxNumberOfSymbols).toBeGreaterThan(1);
  });

  it('tries rotated images — real barcode photos arrive sideways', async () => {
    readBarcodes.mockResolvedValue([{ text: '084114901941' }]);
    await decodeBarcode(B64);
    expect(readBarcodes.mock.calls[0][1].tryRotate).toBe(true);
  });

  it('scans hard — a small symbol in a large frame needs the extra passes', async () => {
    // An upside-down Oreo carton missed at 41ms CPU is what turned this on.
    readBarcodes.mockResolvedValue([{ text: '084114901941' }]);
    await decodeBarcode(B64);
    expect(readBarcodes.mock.calls[0][1].tryHarder).toBe(true);
  });

  it('passes the image through as bytes, not as a string', async () => {
    readBarcodes.mockResolvedValue([{ text: '084114901941' }]);
    await decodeBarcode(B64);
    expect(readBarcodes.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
  });

  it('prepares the wasm module once, not per decode', async () => {
    readBarcodes.mockResolvedValue([{ text: '084114901941' }]);
    await decodeBarcode(B64);
    await decodeBarcode(B64);
    await decodeBarcode(B64);
    // At most once across three decodes, rather than exactly once: the
    // `prepared` latch lives at module scope, so whether the single call lands
    // in THIS test or an earlier one depends on test order. Either way a
    // regression to preparing per-decode shows up here as 3.
    expect(prepareZXingModule.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
