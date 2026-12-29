# Gut Checked — WhatsApp Ingredient-Safety Bot

Gut Checked is a WhatsApp bot that tells people whether a food — or a cosmetic,
supplement, or medicine — is safe for **their** diet: their
vegetarian/eggetarian/vegan profile, Jain or Swaminarayan observance,
allergies, and any personal rules they set. Send a photo of a label
(ingredient list or product front) or ask a question in text; Gut Checked reads the
ingredients, looks the product up, and returns a clear verdict with reasons.

Live at **www.isitjain.us**, deployed on Cloudflare Workers
(`gut-checked`). A separate `gut-checked-staging` worker is
the test environment.

---

## What Gut Checked does

### Scan a label (photo)
- **Ingredient-list photo** — reads and evaluates every ingredient against
  your profile.
- **Product-front photo** — reads the barcode, resolves the real product
  (OpenFoodFacts → USDA → Brave), and evaluates its ingredients.
- The answer is a clear verdict (safe / unsafe / uncertain) **with reasons**:
  the flagged ingredients, a "may contain" advisory if present, and a panel
  of nutrition/claims facts when the label has the data.

### Answer text questions
- "is this vegetarian?", "can I eat this?", "what's in this?"
- Bare product names ("Oreo") resolve through real lookups, not guesses.
- "why" explains the last verdict against your profile as it was at scan time.

### Know your profile
- Base diets: **Vegetarian, Eggetarian, Vegan**. Religious overlays: **Jain,
  Swaminarayan/BAPS**. Personal rules: allergies, dairy-free, gluten-free, and
  any ingredient you flag yourself.
- Set it by typing ("vegetarian, allergic to peanuts and sesame"), tapping a
  picker, or editing later ("remove peanut", "I'm vegan now").
- This is a **vegetarian-focused app** — halal and non-vegetarian are never
  offered, but a user who already holds one keeps it and is answered against
  it honestly.

### Correct and refine
- **undo** / "remove a rule" reverts a rule you no longer want.
- **Swap suggestions** point at a safer alternative when one exists. Parked as
  of 2026-09-12 — the code is in the tree but switched off in every
  environment behind `SWAP_ENABLED` in `wrangler.toml`, so no swap button,
  template or typed "swap" offer reaches anyone today.

### The Jain roots (kept)
Fasting/pachkhan rules, the tithi calendar, sunrise/sunset times, temples and
vegetarian-friendly spots nearby, and sunset/tithi reminders — all still work.

### Language
Responds in the language you write in, including Gujarati and Hindi.

---

## How the verdict is decided

Mostly **deterministic code, not a vibe**. The scan pipeline:

1. **Read** — vision extracts the ingredient list (and product name/barcode
   when visible).
2. **Tag** — every ingredient phrase is matched against a maintained watchlist
   of ~125 tags with aliases, categories, and a "may contain" advisory
   dictionary — including the hidden-animal-ingredient knowledge (gelatin,
   meat stock, fish sauce, E-numbers, lanolin-derived D3, …).
3. **Evaluate** — your profile's rules are applied to the tags; hard bans,
   personal rules, and genuinely uncertain cases are handled separately.
4. **Answer** — a verdict line plus reasons and panel facts (claims vs
   reality, sugar / refined-carbs / sodium checks when nutrition data is on
   the label). A swap suggestion used to ride along here; it is off behind
   `SWAP_ENABLED` (see above).

Anything the engine can't answer deterministically gets a constrained help
path — never a silent guess. The full specification lives in
`docs/INGREDIENT_ENGINE_SPEC.md`.

---

## Profiles supported

| Base diet | Religious overlay | Personal rules |
|---|---|---|
| Vegetarian | Jain | Allergies |
| Eggetarian | Swaminarayan / BAPS | Dairy-free, gluten-free |
| Vegan | Halal (existing holders only, never offered) | Any ingredient you flag |

---

## Stack

| Service | Role |
|---|---|
| Cloudflare Workers | Bot runtime (`worker.js`) + KV cache |
| Supabase (PostgreSQL) | Users, profiles, rules, events, scan history, undo rows |
| Anthropic Claude | Vision (read labels), structured extraction, constrained text help |
| WhatsApp Meta Cloud API | Messaging |
| OpenFoodFacts | Product lookup (barcode + name) |
| USDA FoodData Central | Product lookup (ranked below OFF) |
| FatSecret | Allergen/vegan flags only (never raw ingredients) |
| Brave Search | Fallback product-ingredient lookup |
| Google Places | Temples / vegetarian-friendly spots |

**Deployment:** GitHub Actions deploys **prod** on every push to `main`.
Staging deploys manually: `npx wrangler deploy --env staging`.

---

## Project layout

```
worker.js            — Cloudflare Worker entry (routing only)
wrangler.toml        — deployment config (prod + staging)
migrations/          — Supabase schema, one numbered SQL file per change
src/
  rebuild-food.js    — the label-scan journey (image → verdict)
  ingredient-tagging.js / watchlist.js — ingredient → tags / categories / advisories
  verdict-eval.js / verdict.js / panel-facts.js — evaluation, message, facts
  off-lookup.js / usda-lookup.js / fatsecret-lookup.js / search.js — lookups
  commands.js / pending-registry.js — text commands, profile edits, pending flows
  diet-allergy-parser.js — typed diet/allergy declarations ("vegetarian, allergic to…")
  profiles.js / profile-edit.js / profile-view.js — profile model + editing
  reminders.js / calendar.js / sunset.js / rebuild-restaurant.js — Jain features
  onboarding.js / select-form.js — pickers + the web onboarding form
  supabase.js / database.js / whatsapp.js / claude.js — service clients
  classify.js — one structured-intent call that routes each message
tests/               — vitest suite
```

---

## Development

- **Tests:** `npx vitest run` — 77 files, ~2,300 tests, runs in seconds.
- **No local dev server** — the worker only runs on Cloudflare. Test live
  behaviour by deploying to staging and messaging the WhatsApp number.
- **Structure guards:** `tests/vocabulary-integrity.test.js` locks the
  user-facing word lists (diet words, category aliases, "may contain"
  advisories) so a hand-edited list can't silently break a match.

---

## Memory & specs

- `MEMORY.md` — durable context: decisions, environment traps, and open work.
  Read this first; §7 has session histories, §8 is the backlog/handoff.
- `docs/INGREDIENT_ENGINE_SPEC.md` — the ingredient engine specification.
- `PRODUCT.md`, `ARCHITECTURE.md` — product and architecture notes.
