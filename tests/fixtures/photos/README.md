# Label photos for the scan test plan

Drop the photos in here. The images are gitignored; `manifest.json` (what each
photo IS, and what the right answer is) is committed.

## How to drop them

One folder per product, any filenames you like:

```
tests/fixtures/photos/
  parle-g/          IMG_4471.jpg  IMG_4472.jpg  ...
  kettle-chips/     IMG_4480.jpg  ...
```

Filenames do not matter — the photos get catalogued into `manifest.json` by
looking at them. Keeping each product's shots together is the only thing that
does matter, because several tests pair two shots of the SAME product
(front + back, barcode near + far).

Original camera resolution, please. Do not resize or compress: the barcode
decoder needs the symbol to be roughly 200px wide or more in the FILE, and
`docs/TEST_PLAN_SCAN.md` §1 tests exactly where that floor sits.

## The six shots per product

| Shot | What it is for |
|---|---|
| back label, clean and sharp | the baseline — branch A should read it |
| back label, deliberately cut off | §3, the partial-panel guard |
| front of pack only | branch B, the lookup chain |
| barcode close up | §1, decode |
| barcode from ~1m away | §1, the ~200px floor |
| deliberately blurry | §3.6 and the blur gate |

## What the manifest is for

`docs/TEST_PLAN_SCAN.md` says a test without a known right answer is a demo,
not a test. So for each product the manifest records the ingredient list off
the packet and what the verdict SHOULD be per profile — decided from the
packet, before anyone sees what the app says.
