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

// Returns the digits as a string, or null. Never throws.
export async function decodeBarcode(base64) {
  if (!base64) return null;
  try {
    prepareOnce();
    const t0 = Date.now();
    // The reader decodes the JPEG itself (stb_image is compiled into the wasm),
    // which is what makes this viable on Workers at all — there is no
    // OffscreenCanvas or createImageBitmap in the runtime to decode it for us.
    const results = await readBarcodes(base64ToBytes(base64), READER_OPTIONS);
    const digits = [...new Set(
      (results || [])
        .map((r) => (typeof r?.text === 'string' ? r.text.replace(/\D/g, '') : ''))
        .filter(Boolean)
    )];
    const ms = Date.now() - t0;

    if (digits.length === 0) {
      console.log(`[barcode] decode_miss ms=${ms}`);
      return null;
    }
    if (digits.length > 1) {
      // Two different symbols in frame — a shelf tag beside the product, or a
      // multipack. Refusing is the whole point; see maxNumberOfSymbols above.
      console.log(`[barcode] decode_ambiguous count=${digits.length} ms=${ms}`);
      return null;
    }
    console.log(`[barcode] decode_ok digits=${digits[0]} ms=${ms}`);
    return digits[0];
  } catch (err) {
    // Includes the case where the wasm module fails to instantiate at all.
    // Silent degradation to the model's transcription is correct: a decoder
    // that cannot load must not take the scan down with it.
    console.log(`[barcode] decode_error err=${err.message}`);
    return null;
  }
}
