import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The only reason this file exists (2026-08-10): src/barcode-decode.js
// statically imports the compiled `zxing_reader.wasm`, which the Workers
// runtime resolves to a WebAssembly.Module but Node/vite cannot load at all —
// without the alias below, EVERY test importing identify.js fails to collect.
//
// The stub makes the decoder fail at call time instead of import time, which
// is the same path production takes if the wasm ever fails to instantiate.
//
// fileURLToPath, not URL#pathname: this repo lives under a directory with a
// space in it ("Samta Agent"), and pathname hands back the %20-encoded form,
// which resolves to nothing.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: 'zxing-wasm/reader/zxing_reader.wasm',
        replacement: fileURLToPath(new URL('./tests/stubs/zxing-wasm-module.js', import.meta.url)),
      },
    ],
  },
});
