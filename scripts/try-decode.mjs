// ============================================
// try-decode.mjs — run the barcode decoder over local image files, off-Worker.
//
//   node scripts/try-decode.mjs path/to/photo.jpg [more.jpg ...]
//
// Exists because debugging a `decode_miss` through WhatsApp -> staging -> tail
// is a slow loop with no way to vary one setting at a time. This loads the same
// zxing reader with the same options as src/barcode-decode.js, then re-runs each
// image under a few alternative option sets so a miss can be attributed:
// too-small symbol, rotation, downscaling, or genuinely unreadable.
//
// Node needs the wasm as BYTES (wasmBinary); Workers gets a compiled module via
// import. That is the only intentional difference from production.
// ============================================
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';

// Resolve via the package's exported subpath (dist/es/reader/index.js), then
// walk to the sibling wasm at dist/reader/ — the raw dist path is not itself
// in the package's `exports` map, so require.resolve on it throws.
const wasmPath = fileURLToPath(
  new URL('../../reader/zxing_reader.wasm', import.meta.resolve('zxing-wasm/reader'))
);

await prepareZXingModule({
  overrides: { wasmBinary: (await readFile(wasmPath)).buffer },
  fireImmediately: true,
});

const RETAIL = ['EAN13', 'EAN8', 'UPCA', 'UPCE'];

// First entry mirrors src/barcode-decode.js exactly; the rest isolate one
// variable each, so a miss points at a specific cause rather than "it failed".
const VARIANTS = [
  ['production', { formats: RETAIL, tryRotate: true, tryInvert: false, tryHarder: true, maxNumberOfSymbols: 2 }],
  ['no downscale', { formats: RETAIL, tryRotate: true, tryInvert: false, tryHarder: true, maxNumberOfSymbols: 2, tryDownscale: false }],
  ['all formats', { tryRotate: true, tryInvert: false, tryHarder: true, maxNumberOfSymbols: 2 }],
  ['invert too', { formats: RETAIL, tryRotate: true, tryInvert: true, tryHarder: true, maxNumberOfSymbols: 2 }],
  ['everything', { tryRotate: true, tryInvert: true, tryHarder: true, tryDownscale: false, maxNumberOfSymbols: 5 }],
];

for (const file of process.argv.slice(2)) {
  const bytes = new Uint8Array(await readFile(file));
  console.log(`\n${file}  (${(bytes.length / 1024).toFixed(0)} KB)`);
  for (const [label, options] of VARIANTS) {
    const t0 = performance.now();
    try {
      const results = await readBarcodes(bytes, options);
      const ms = (performance.now() - t0).toFixed(0);
      const hits = (results || []).map((r) => `${r.text} [${r.format}]`);
      console.log(`  ${label.padEnd(14)} ${ms.padStart(5)}ms  ${hits.length ? hits.join(', ') : '— miss'}`);
    } catch (err) {
      console.log(`  ${label.padEnd(14)}        error: ${err.message}`);
    }
  }
}
