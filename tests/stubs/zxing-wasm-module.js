// Stand-in for the compiled `zxing_reader.wasm` module import, used ONLY by
// vitest (aliased in vitest.config.js). Node/vite cannot load a .wasm file as
// an ES module the way the Workers runtime does, and the tests in this repo
// cover pure logic, not the decoder itself (which is exercised live on
// staging, per the CLAUDE.md convention for network/runtime-dependent code).
//
// Exporting a non-Module value is deliberate: barcode-decode.js's
// `new WebAssembly.Instance(...)` then throws, its try/catch returns null, and
// identify.js falls back to the model's transcription — which is exactly the
// production degradation path, so the tests exercise it for free.
export default null;
