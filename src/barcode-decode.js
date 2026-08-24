// ============================================
// barcode-decode.js — real barcode decoding from the scan photo (2026-08-10).
//
// WHY THIS EXISTS. Until now the only barcode reader was the vision model
// transcribing the digits printed under the bars. Six real staging scans of
// real packaging produced four distinct, reproducible failure shapes:
//
//   - a neighbouring code bled in       (Trader Joe's "SKU# 01489-02528")
//   - a length no symbology has         (10 digits on a Kettle bag)
//   - the outer digit dropped/migrated  (028400705769 -> 284007057690)
//   - two adjacent digits transposed    (079480009068 -> 079480090068)
//
// All four are precision failures on a dense repetitive pattern, which is
// exactly what OCR is worst at and what a barcode is engineered against: the
// BARS carry a check digit and geometric redundancy that printed digits do
// not. A decoder either reads the symbol or fails; it does not produce a
// plausible-but-wrong number the way a transcription can.
//
// SEPARATE from the tuned prompt in identify.js, deliberately. The prompt
// change targets the two failures a model can self-check (a neighbouring
// code, an impossible length). It cannot fix a transposition. These are two
// independent shots at the same signal, and identify.js prefers this one.
//
// COST MODEL. Runs inside the existing Promise.all alongside the vision call
// (2.0-6.4s in real staging logs), so a ~50-300ms decode adds no wall time.
// The real budgets to watch are Workers' 10ms CPU limit on the free plan and
// the isolate startup cost of a ~1MB wasm module — both measured on staging,
// not assumed. Reader options below are chosen for that budget: see the
// comments on each.
//
// MEASURED LIMIT (scripts/try-decode.mjs, 2026-08-10). Decoding depends on the
// barcode's ABSOLUTE pixel width, not its size relative to the frame:
//
//    130px wide  -> miss        180px wide  -> miss
//    200px wide  -> decodes     260px wide  -> decodes
//
// An EAN-13 is 95 modules, so under ~200px there are fewer than 2 pixels per
// bar and JPEG smears them together — the information is not in the file, and
// no reader option recovers it (all five variants in that script were tried).
// A phone photo of a real package gives the symbol 800-1500px and decodes
// comfortably; a ~500px retailer catalog thumbnail does not. This is the one
// case where the model's transcription is the STRONGER signal, since printed
// digits are far larger features than individual bars — which is why both run
// and neither is authoritative on its own.
//
// SAFETY. Every failure path returns null so the caller falls back to the
// model's transcription, unchanged. This function must never throw and must
// never return a number it is not sure about — an ambiguous frame (two
// different symbols) returns null rather than picking one, because a
// confident wrong barcode fetches a different product's ingredients.
// ============================================

import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';
import wasmModule from 'zxing-wasm/reader/zxing_reader.wasm';
import { cropAndEnhance } from './image-quality.js';

// Workers hands an already-COMPILED WebAssembly.Module from the import above,
// not the raw bytes — so the `wasmBinary` override the library documents for
// Node cannot be used, and `locateFile` (fetch from a CDN) is both slower and
// blocked by the runtime. `instantiateWasm` is the Emscripten hook that takes
// a module we already hold. Registered once at module scope; the library
// caches the instantiated module internally after the first read.
let prepared = false;
function prepareOnce() {
  if (prepared) return;
  prepareZXingModule({
    overrides: {
      instantiateWasm(imports, successCallback) {
        const instance = new WebAssembly.Instance(wasmModule, imports);
        successCallback(instance, wasmModule);
        return instance.exports;
      },
    },
  });
  prepared = true;
}

// Retail 1D only. Narrowing the format set is the single biggest CPU lever
// available: the default scans for QR, DataMatrix, Aztec, PDF417 and every
// industrial linear symbology, none of which appear on grocery packaging.
// EAN8 is included even though validateUpcChecksum (off-lookup.js) currently
// accepts only 12-13 digits — reading the symbol correctly is this module's
// job, and what the lookup layer accepts is a separate policy.
const RETAIL_FORMATS = ['EAN13', 'EAN8', 'UPCA', 'UPCE'];

const READER_OPTIONS = {
  formats: RETAIL_FORMATS,
  // Real scans arrive rotated — the Frito-Lay and Kettle photos tonight were
  // both sideways, because a barcode on a bag is read by turning the bag, not
  // the phone. Worth its CPU cost; without it those scans cannot decode at all.
  tryRotate: true,
  // Grocery barcodes are dark-on-light by definition (the quiet zone is part
  // of the printing spec), so inverted scanning is pure waste here.
  tryInvert: false,
  // Turned ON 2026-08-10, same night it was added, on the evidence the comment
  // that used to sit here asked for: an Oreo carton photographed upside down,
  // barcode small in a large frame, came back `decode_miss` at 41ms CPU — a
  // legible symbol missed with the budget almost untouched. tryHarder runs
  // additional passes at more scan-line densities, which is exactly what a
  // small symbol in a big image needs. Measured scans sat at 95-204ms CPU
  // before this, so there is room; watch cpuTime in the tail if that changes.
  tryHarder: true,
  // 2, not 1, on purpose: we need to SEE a second symbol to know the frame is
  // ambiguous. Capping at 1 would silently return whichever the scanner hit
  // first, which is the "confidently wrong product" failure this whole module
  // exists to remove.
  maxNumberOfSymbols: 2,
};

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ── Decision logic (shared by every read path) ─────────────────────────────
// The SAFETY rule this whole module exists to enforce: a frame showing TWO
// DIFFERENT symbols is ambiguous and must return null — a confident wrong
// barcode fetches a different product's ingredients. Duplicate reads of the
// SAME symbol are corroboration, not ambiguity. `stripAddOn` (A3's eanAddOn
// variant): ZXing appends a 2/5-digit EAN/UPC supplement to the symbol text, so
// a 14/15/18-digit read is really a valid 12/13-digit barcode plus supplement —
// normalize those to their base BEFORE the uniqueness check, or base+add-on
// looks like two "different" digits and every supplemented barcode reads as
// ambiguous.
function decide(results, { stripAddOn = false } = {}) {
  const raw = [...new Set(
    (results || [])
      .map((r) => (typeof r?.text === 'string' ? r.text.replace(/\D/g, '') : ''))
      .filter(Boolean)
  )];
  if (raw.length === 0) return { digits: null, reason: 'miss' };
  const unique = [...new Set(stripAddOn ? raw.map(normalizeAddOn).filter(Boolean) : raw)];
  if (unique.length === 0) return { digits: null, reason: 'miss' };
  if (unique.length > 1) return { digits: null, reason: 'ambiguous' };
  return { digits: unique[0], reason: 'ok' };
}

// Reduces an EAN/UPC text carrying a 2/5-digit supplement to its base length.
// A real retail barcode is 8 (EAN-8/UPC-E), 12 (UPC-A) or 13 (EAN-13) digits;
// anything longer with a 2/5-digit tail is base+supplement. 13 stays 13 — it
// could be a genuine EAN-13 OR an EAN-8+5, and reducing it would manufacture an
// 8-digit read out of a legitimate 13; the downstream checksum
// (validateUpcChecksum) is the only authority that can tell, so leave it alone.
// Anything else is not a retail barcode and is dropped.
export function normalizeAddOn(digits) {
  if (digits.length === 8 || digits.length === 12 || digits.length === 13) return digits;
  if (digits.length === 10) return digits.slice(0, 8);   // EAN-8 + 2
  if (digits.length === 14) return digits.slice(0, 12);  // UPC-A + 2
  if (digits.length === 15) return digits.slice(0, 13);  // EAN-13 + 2
  if (digits.length === 18) return digits.slice(0, 13);  // EAN-13 + 5
  return null;
}

async function runDecode(input, options, { stripAddOn = false } = {}) {
  return decide(await readBarcodes(input, options), { stripAddOn });
}

// A3 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): rescue attempts after a clean miss.
// Each isolates ONE variable the earlier measurement (scripts/try-decode.mjs)
// flagged as plausible; the primary option set stays the long-proven one. Ran
// ONLY on a miss, never on an ambiguous read — ambiguity is a safety state, not
// a retry state. tryDownscale is likely the library default already (zxing-cpp
// defaults to true) — the explicit entry is documentation AND a variant, not an
// assumed behavior change; confirm against the docs before trusting it as one.
const LADDER = [
  // Low-contrast / uneven lighting: global-histogram binarization vs the
  // default LocalAverage.
  { label: 'binarizer_global', options: { ...READER_OPTIONS, binarizer: 'GlobalHistogram' } },
  // EAN/UPC with a 2/5-digit supplement (magazines, some shelf tags). The
  // stripAddOn flag normalizes base+add-on into the base digits so a genuine
  // supplemented barcode is not mistaken for an ambiguous frame.
  { label: 'add_on', options: { ...READER_OPTIONS, eanAddOnSymbol: 'Read' }, stripAddOn: true },
  // Symbol far larger than the scan line density expects — downscale in steps
  // so a huge symbol fits the detector's native scan-line budget.
  { label: 'downscale_explicit', options: { ...READER_OPTIONS, tryDownscale: true, downscaleFactor: 3, downscaleThreshold: 500 } },
];

// Returns the digits as a string, or null. Never throws. PRIMARY attempt only
// (long-proven option set); the ladder is a separate entry point so a caller
// that needs the rescue can opt in explicitly (identify.js does).
export async function decodeBarcode(base64) {
  if (!base64) return null;
  try {
    prepareOnce();
    const t0 = Date.now();
    // The reader decodes the JPEG itself (stb_image is compiled into the wasm),
    // which is what makes this viable on Workers at all — there is no
    // OffscreenCanvas or createImageBitmap in the runtime to decode it for us.
    const { digits, reason } = await runDecode(base64ToBytes(base64), READER_OPTIONS);
    const ms = Date.now() - t0;
    if (reason === 'ok') {
      console.log(`[barcode] decode_ok digits=${digits} ms=${ms}`);
      return digits;
    }
    if (reason === 'ambiguous') {
      // Two different symbols in frame — a shelf tag beside the product, or a
      // multipack. Refusing is the whole point; see maxNumberOfSymbols above.
      console.log(`[barcode] decode_ambiguous ms=${ms}`);
      return null;
    }
    console.log(`[barcode] decode_miss ms=${ms}`);
    return null;
  } catch (err) {
    // Includes the case where the wasm module fails to instantiate at all.
    // Silent degradation to the model's transcription is correct: a decoder
    // that cannot load must not take the scan down with it.
    console.log(`[barcode] decode_error err=${err.message}`);
    return null;
  }
}

// Primary + bounded rescue ladder. Same contract as decodeBarcode (digits or
// null, never throws). The ladder adds CPU only on a clean miss, capped at the
// variants above; an ambiguous primary read refuses immediately — no retry set
// can make a genuinely ambiguous frame unambiguous.
export async function decodeBarcodeWithVariants(base64) {
  if (!base64) return null;
  try {
    prepareOnce();
    const t0 = Date.now();
    const primary = await runDecode(base64ToBytes(base64), READER_OPTIONS);
    if (primary.reason === 'ok') {
      console.log(`[barcode] decode_ok digits=${primary.digits} ms=${Date.now() - t0}`);
      return primary.digits;
    }
    if (primary.reason === 'ambiguous') {
      console.log(`[barcode] decode_ambiguous ms=${Date.now() - t0}`);
      return null;
    }
    for (const variant of LADDER) {
      const vt = Date.now();
      let result;
      try {
        result = await runDecode(base64ToBytes(base64), variant.options, { stripAddOn: !!variant.stripAddOn });
      } catch (err) {
        console.log(`[barcode] variant_error=${variant.label} err=${err.message}`);
        continue;
      }
      if (result.reason === 'ok') {
        console.log(`[barcode] decode_ok variant=${variant.label} digits=${result.digits} ms=${Date.now() - vt}`);
        return result.digits;
      }
      if (result.reason === 'ambiguous') {
        console.log(`[barcode] variant_ambiguous=${variant.label} ms=${Date.now() - vt}`);
        continue;
      }
      console.log(`[barcode] variant_miss=${variant.label} ms=${Date.now() - vt}`);
    }
    console.log(`[barcode] decode_miss all_variants ms=${Date.now() - t0}`);
    return null;
  } catch (err) {
    console.log(`[barcode] decode_error err=${err.message}`);
    return null;
  }
}

// A2 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): crop + enhance + re-decode a barcode
// region the vision model located. Runs ONLY after the primary/ladder missed —
// the bbox comes from the model, so it can only exist after the vision call
// returns. The caller must treat this as a bounded rescue, never the primary:
// the crop+upscale decode itself is small, but the jpeg decode underneath
// (image-quality.js) is ~200-450ms of pure-JS CPU. Same ambiguity gate as every
// other path — a wrong crop yields a miss, never a confident wrong barcode.
export async function decodeBarcodeCropped(base64, bbox, options = {}) {
  if (!base64 || !bbox) return null;
  try {
    prepareOnce();
    const img = cropAndEnhance(base64, bbox, options);
    if (!img) {
      console.log(`[barcode] crop_failed`);
      return null;
    }
    const t0 = Date.now();
    // zxing-wasm accepts ImageData-shaped { data, width, height } (RGBA).
    const { digits, reason } = decide(await readBarcodes(img, READER_OPTIONS));
    console.log(`[barcode] crop_${reason}${digits ? ' digits=' + digits : ''} w=${img.width} ms=${Date.now() - t0}`);
    return digits;
  } catch (err) {
    console.log(`[barcode] crop_error err=${err.message}`);
    return null;
  }
}
