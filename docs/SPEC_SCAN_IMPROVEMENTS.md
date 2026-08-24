# Spec — Scan pipeline improvements: barcode, front-of-pack, blur

**Status:** approved for implementation · **Date:** 2026-08-20
**Scope:** `src/barcode-decode.js`, `src/identify.js`, `src/rebuild-food.js`, `src/claude.js`, `src/off-lookup.js`, `src/verdict-cache.js`, `src/scan-history.js`, `src/whatsapp.js`, `src/image-quality.js` (new), `migrations/`

---

## 0. Summary

| ID | Work | What it does | Cost | Efficiency |
|---|---|---|---|---|
| S0 | **Decoder spike** | Prove a JPEG→RGBA decode runs in Workers | $0 | Gates A2 + C1 |
| A1 | UX copy | Tell users to frame the barcode bigger | $0 | High |
| A2 | Crop + upscale + re-decode | Vision returns barcode bbox → crop, 2×, sharpen, re-decode on miss | $0 | Medium (borderline band only) |
| A3 | ZXing option tuning | `binarizer`, `eanAddOnSymbol`, explicit `tryDownscale` as a rescue ladder | $0 | Low–Medium |
| B1 | Measure first | 4 queries answer coverage vs accuracy | $0 | High (gates B2) |
| B2 | Name canonicalization + cache | Map noisy OCR name → canonical OFF/USDA **name** (never code) | $0 | Medium (gated on repeat rate) |
| C1 | Sharpness telemetry | Log `blur_score`; **no hard skip in v1** | $0 (+jpeg-js) | High |
| C2 | Retake copy | Specific blur instructions | $0 | High (complement) |
| C3 | Cloud deblur (gated) | Real-ESRGAN-style restore, identity path only | ~$0.003–0.01/img + latency | Low–Med, high risk |

**Design rule carried through everything below:** any enhancement may only *add candidates*; it can never become the authoritative read. "Omitting when unsure" beats "a confident wrong answer about food someone is about to eat." Every rescue path must fail open to the existing behavior.

---

## 1. Context & constraints (from code review)

- **Model:** `claude-haiku-4-5-20251001`, single constant `MODEL_ID` in `claude.js`, used for *all* calls. Pricing: in $1/M, out $5/M, cacheRead $0.10/M, cacheWrite $2/M.
- **Barcode:** local `zxing-wasm` decode (`barcode-decode.js`), concurrent with the vision call, restricted to `EAN13/EAN8/UPCA/UPCE`, `tryRotate`, `tryHarder`, `maxNumberOfSymbols:2`. **Measured limit: ~200px absolute barcode width** — below that JPEG smears the bars and "the information is not in the file."
- **Front-of-pack:** one vision call → branch B resolution rank (OFF-by-barcode → OFF-by-name strict gate → USDA → Brave). Documented failures: names read inconsistently, `variant` empty/fabricated, OFF/USDA Indian coverage unknown.
- **Blur:** no image preprocessing anywhere; blur is only the model's `ingredients_legible:false`. Deliberate decision exists *not* to downscale images (resolution is the whole game).
- **Workers constraints:** no `canvas`/`createImageBitmap`; script-size limit 3MB; wasm is the only way to touch pixels — except that `@jsquash/jpeg` needs `new Worker`/`worker_threads`, so **jpeg-js (pure JS) was chosen instead** (S0).
- **Spend caps:** $8 image / $10 total per day (ARCHITECTURE.md) — every paid call hits these.
- **Prompt cache:** two cached prefixes (tools / no-tools). Any `SCAN_TOOL` schema change forces a fresh `cache_w` at 2× on the next scan — a transient cost spike, not a break, expected on A2.

---

## 2. Step 0 — Decoder spike (blocks A2 + C1)

**What:** A2 (crop+upscale) and C1 (blur score) both need to decode JPEG → RGBA pixels in a Worker.

**Outcome (done 2026-08-20, `scripts/spike-jpeg-decode.mjs`):**
- **Chosen: `jpeg-js` (^0.4.4)** — pure JavaScript, no wasm, no runtime-specific APIs. The only candidate *guaranteed* to run in Cloudflare Workers (`@jsquash/jpeg` routes through `new Worker` in browsers and `worker_threads` in Node — neither exists in Workers).
- **Measured cost:** decode 64–140ms at 239px–1280px, ~200–450ms at WhatsApp's ~1600px size; the downsampled Laplacian adds only 3–20ms.
- **Metric validated:** variance-of-Laplacian separates a sharp photo (~16k) from a 9×9-blurred copy (~0.7k) by ~25×.

**Because of that CPU cost, two corrections were learned live (2026-08-20):**
1. **`waitUntil` CPU counts against the same invocation budget.** The blur score in `logScanHistory` runs inside the scan's `waitUntil` task, and Cloudflare's CPU limit covers the whole invocation — so even "fire-and-forget" jpeg-js is not free. The blur decode runs *after* the verdict is sent (verified: `sendVerdictWithAsk` precedes `logScanHistory`), so a tip-over there only loses the blur write, never the verdict.
2. **The A2 crop decode was on the critical path** (after the vision call, before the verdict) — a 12MP phone photo through jpeg-js is ~1.4s of pure-JS CPU and killed a real scan (`outcome: exceededCpu` at `cpuTime: 2020ms`; the verdict was never sent). Fixed with a **JPEG-header dimension gate** (`MAX_DECODE_PIXELS = 1.5MP`): every jpeg-js decode first reads width/height from the SOF marker (~1-20ms, no pixel decode) and refuses anything over the budget. Large images get null (no crop rescue, no blur score) — the scan proceeds exactly as before these features existed.


---

## 3. Workstream A — Barcode scanning

### A1 — UX copy: frame the barcode bigger

Update recovery copy so the *only* real decode failure mode (sub-200px symbol) is addressed at capture time. The unresolved-scan ask now **splits the barcode case**:
- **`kind === 'barcode' && !scan.barcode`** (barcode seen, not decoded → capture problem): *"I can see a barcode but couldn't read it… Move closer so the barcode fills most of the frame and hold steady…"*
- **`scan.barcode` set** (decoded, no product match → coverage problem): unchanged *"couldn't match it to a product"* ask.

Copy changes are not in WhatsApp templates → no Meta review. No test asserts the old strings (verified). **$0. High.**

### A2 — Crop + upscale the barcode region, then re-decode (bbox rescue)

On a **decode miss**, use the vision model's reported barcode location to crop that region, upscale 2×, sharpen, re-decode.

- **`SCAN_TOOL`** gains optional `barcode_bbox` `{x,y,w,h}` in **normalized 0–1 coordinates** (Claude resizes images internally; fractions sidestep the pixel-mapping problem). Optional only — the `required` array stays `['kind','ingredients_legible']`.
- **`identifyImage`**: after `Promise.all`, if `decoded == null && bbox` present → `await decodeBarcodeCropped(base64, bbox)` with `normalizeBbox` clamping + ~20% margin (a tight crop cuts the quiet zone). Fires `onBarcode` on success so the speculative lookup still overlaps downstream work.
- **`decodeBarcodeCropped`** (barcode-decode.js): `cropAndEnhance` (image-quality.js) → `readBarcodes(ImageData)` — zxing-wasm accepts ImageData-shaped RGBA, no re-encode.
- **Accepted limits:** runs serially after the vision call on the miss path (~300–500ms); sub-130px symbols unrecoverable (info already lost); the `barcode_bbox` schema change forces a one-off 2× `cache_w`.
- **Correctness:** a wrong crop is a `crop_failed` miss; the same ambiguity + downstream checksum + name cross-check gates apply.
- **Tests:** crop path mocked in `tests/identify.test.js` (wasm decode verified live on staging per CLAUDE.md).

**$0 (+jpeg-js). Medium.**

### A3 — Tune ZXing reader options (rescue ladder)

Keep the current fast, proven option set as the primary attempt. On a **clean miss**, run a bounded ladder; an **ambiguous** primary read refuses immediately (no retry set makes a frame unambiguous):

| Attempt | Options | Targets |
|---|---|---|
| Primary (unchanged) | `formats: [EAN13,EAN8,UPCA,UPCE]`, `tryRotate:true`, `tryHarder:true`, `tryInvert:false`, `maxNumberOfSymbols:2` | the common case |
| Variant 1 | + `binarizer: 'GlobalHistogram'` | low-contrast / uneven lighting |
| Variant 2 | + `eanAddOnSymbol: 'Read'` | EAN/UPC with 2/5-digit supplement |
| Variant 3 | explicit `tryDownscale: true`, `downscaleFactor: 3`, `downscaleThreshold: 500` | symbol too large relative to frame |

**Verified against `node_modules/zxing-wasm` `.d.ts`:** `binarizer`, `eanAddOnSymbol`, `tryDownscale`/`downscaleFactor`/`downscaleThreshold` all exist — no bad-API risk.

**Correctness details handled in code:**
1. **Supplement stripping** (`normalizeAddOn`): a 14/15/18-digit read is a valid 12/13-digit base + 2/5-digit supplement → reduced to its base **before** the ambiguity check, or every supplemented barcode would read as "ambiguous." 13 stays 13 (could be genuine EAN-13 or EAN-8+5 — the downstream checksum is the only authority).
2. **`tryDownscale` default** likely already true (zxing-cpp default) → the explicit entry is documentation AND a variant, not an assumed behavior change. Confirm before trusting it as one.

**$0. Low–Medium.** *(Not blocked on S0.)*

---

## 4. Workstream B — Front-of-pack

### B1 — Measure first (blocks B2)

Run the queries in `scripts/scan-metrics.sql` (migration 022's three + a new repeat-rate query) in **both** staging and prod Supabase:
1. **Branch A/B split** — `input_kind` distribution.
2. **Coverage** — `lookup_source` distribution. ⚠️ **Confirm the enum first** (the 022 comment lists `label|upc|off_name|brave` but MEMORY §7h says USDA paths write `usda_upc`/`usda_name`). A high `brave` share = low OFF/USDA coverage = coverage work matters more than anything else.
3. **Barcode present vs decoded** — sanity-checks A1/A2/A3.
4. **Repeat rate** (new) — decides B2: if the top ~200 identities cover most scans, B2 pays off.

**$0. High.** *No code ships in B2 before these are run.*

### B2 — Name canonicalization + cache — **GATED ON B1.4**

Map noisy OCR names to a canonical OFF/USDA **name** (via `off-lookup.js`'s existing token logic), persist `name_alias:` KV mappings with TTLs by rank, substitute into the lookup and `buildCacheKey`.

**Hard safety rule (from review):** the alias maps **name → canonical name only** — never to a code/UPC, because `lookupByUpc` does not consult the name gate and a wrong name→UPC mapping would fetch a different product's ingredients with **no cross-check**. (Confirmed: ARCHITECTURE.md:194, MEMORY.md:1048.) Name→code is only ever acceptable if populated from a checksum-validated barcode or a prior successful gated match, with a high confidence tier.

**$0. Medium. Do not build until B1.4 shows repeat scans exist.**

---

## 5. Workstream C — Blur

### C1 — Sharpness telemetry (no hard skip in v1)

**v1 is telemetry-only — no skip.** A hard skip can *regress answer rate*: a blurry front-of-pack photo with a readable brand name, or a decodable barcode, still resolves today via branch B; skipping throws that away.

- **`src/image-quality.js`** (new): `decodeJpegToRgba`, `jpegDimensions`, `laplacianVariance`, `blurScoreFromBase64` — all pure, fail-open, never throw. **Dimension-gated:** every decode first reads the JPEG header and refuses images over `MAX_DECODE_PIXELS = 1.5MP` (bounds jpeg-js CPU to ~150ms; see §2).
- **`logScanHistory(env, ctx, phone, fields, base64)`**: computes `blur_score` inside its own deferred `waitUntil` task, *after* the verdict is sent (safe to lose, never blocks the answer). Decode failure or an over-budget image → row inserts with `blur_score` null.
- **Migration `028_blur_score.sql`**: `blur_score real` nullable. **Ordering is a real breakage**: the column must exist in BOTH projects *before* the code writes it, or PostgREST rejects the whole row and `logScanHistory` swallows it → silently empty `scan_history` (the exact failure 022 documents).
- **Never gate the barcode path on blur** — a blurry barcode can still decode.
- **Deferred (revisit after data):** a hard "skip + instant retake" gate, only if telemetry proves blur is a large share *and* kills identity.

**$0 (+jpeg-js). High.**

### C2 — Retake copy

Specific blur guidance ("hold steady, tap to focus, get more light, fill the frame with the text") in `SCAN_FAILED_RETRY` and the `ingredient_panel` ask. Not in templates → no Meta review. **$0. High (complement).**

### C3 — Cloud deblur (gated, optional, identity path only)

Real-ESRGAN/SwinIR/NAFNet-style restoration via a hosted API, **only** if C1's telemetry proves blur is a large share *and* it's killing **identity** — never ingredient transcription (ESRGAN can hallucinate/alter text). The deblurred image is a second opinion that still must clear the checksum + strict-gate nets. **Do not build in this pass.**

---

## 6. Sequencing & dependencies

| Order | Work | Depends on |
|---|---|---|
| 0 | S0 — decoder spike (**DONE**: jpeg-js chosen, metric validated) | — |
| 1 | B1 — run `scripts/scan-metrics.sql` (both projects) | — |
| 2 | A1 + C2 — copy changes (**DONE**) | — |
| 3 | A3 — ZXing variant ladder + add-on strip (**DONE**) | — |
| 4 | C1 — blur telemetry + migration 028 (**DONE in code**; migration must be applied before deploy) | S0 |
| 5 | A2 — bbox crop+upscale rescue (**DONE in code**; needs live staging verification) | S0 + SCAN_TOOL field |
| 6 | B2 — name canonicalization + cache | B1 (repeat rate) — **NOT BUILT** |

---

## 7. Risks & open questions

1. **S0 decoder CPU — HIT LIVE AND FIXED (2026-08-20).** jpeg-js is pure-JS and scales with pixels: ~1.4s @12MP. A real scan died at `cpuTime=2020ms` (`outcome: exceededCpu`) when the A2 crop decoded a phone photo on the critical path — the verdict was never sent. Fixed with `MAX_DECODE_PIXELS = 1.5MP` (JPEG-header gate, ~1-20ms, before any pixel decode) so jpeg-js can never exceed ~150ms; over-budget images no-op the crop and blur. **Re-measure real scan cpuTime in the tail before ever raising the gate.**
2. **Coordinate space for the bbox (A2)** — normalized 0–1 coords; verify on staging with the known sideways cases (Frito-Lay/Kettle).
3. **`lookup_source` enum drift (B1.2)** — confirm `usda_upc`/`usda_name` before reading coverage.
4. **`tryDownscale` default (A3)** — verify it's already `true` (doc-only) vs. a real behavior change.
5. **Prompt-cache invalidation (A2)** — the `SCAN_TOOL` schema change forces a 2× `cache_w` on the next scan; expected.
6. **B2 gate bypass** — closed by the name→name-only rule; re-verify before any future name→code work.
7. **C1 migration ordering** — apply migration 028 in BOTH projects before deploying the code that writes `blur_score`.

---

## 8. Cost model (steady state)

| Item | Marginal cost |
|---|---|
| A1, A3, C2, B1, B2 | $0 |
| A2, C1 | $0 (+`jpeg-js`, ~200–450ms CPU off the reply path) |
| C3 | ~$0.003–0.01/image + 2–10s (not built this pass) |

Nothing raises the *common-path* cost; the CPU items fire only on failure or blur paths. No model-swap cost in this pass (B3 deferred by decision).

---

## 9. Testing & acceptance

- **S0:** decoder runs in a real Worker; bundle-size delta measured.
- **A2/A3:** `tests/barcode-decode.test.js` — ladder returns same digits, refuses ambiguous frames, strips 2/5-digit add-ons before checksum, never throws; crop path mocked in `tests/identify.test.js`.
- **C1:** `tests/image-quality.test.js` (sharp vs flat separation, fail-open) + `tests/scan-history.test.js` (blur_score in body for a real JPEG, omitted for text/garbage, never throws).
- **Live:** every item has a documented staging verification step (the pattern this repo already enforces for the barcode decoder).


