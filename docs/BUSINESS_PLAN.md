# Samta Pivot — Business Plan

> Ingredient intelligence for the Indian diaspora, on WhatsApp.
> Working draft — pressure-test before it feeds the PRD.

---

## 1. One-line thesis

Every generic label-scanner app gets Indian food culture wrong. Samta is the
WhatsApp-native ingredient checker that understands *eggless*, *no onion no
garlic*, *vrat*, *Jain*, *halal*, and South Asian health realities (lactose
intolerance, diabetes, PCOS) — and it learns each user's restrictions from how
they actually ask, instead of making them fill out a survey.

**Audience:** Indian-origin adults in their 20s–40s living in the US, UK,
Canada, and similar diaspora markets, shopping in Western grocery stores where
labels don't speak their dietary language.

**Channel:** WhatsApp only. No app to install, already where this demographic
lives, lowest cost to run.

---

## 2. ICPs — who we serve, in priority order

Each ICP maps to a tier from the category analysis. Granular flag lists follow
in §3.

### Tier 1 ICPs (launch)

| ICP | Persona sketch | Categories they activate | Why they're first |
|---|---|---|---|
| **The default vegetarian** | 28-year-old in New Jersey; grew up veg, checks labels reflexively but Western labels hide gelatin/rennet/carmine in unfamiliar names | Vegetarian, Eggless | Largest population; shortest hop from today's product; "eggless" is a gap every Western app misses |
| **The observant traditional** | 35-year-old Jain/Swaminarayan/Vaishnav parent; needs no-onion-no-garlic or full Jain rules; extended family relies on their judgment | Jain, No Onion No Garlic, Swaminarayan, Satvik, Vrat-friendly | Existing trust base; highest willingness to evangelize; Samta's proven wedge |
| **The halal-conscious** | 30-year-old Indian Muslim professional; alcohol-derived and pork-derived ingredients hide in Western products (vanilla extract, E471, gelatin) | Halal, Alcohol-free, Gelatin-free | Large population, clean rule set, same engine as veg overlays |
| **The lactose-intolerant (often undiagnosed)** | 32-year-old who feels bad after dairy but has never connected it to a label; South Asians have among the world's highest lactase non-persistence rates | Dairy-free / Lactose-free | Huge latent need, low current awareness = "did you know" acquisition content writes itself |
| **The allergy parent** | 38-year-old checking every school snack for a nut-allergic kid; zero tolerance for error | Peanut-free, Tree-nut-free, Sesame-free, Soy-free | Safety-critical → highest retention and highest forwarding behavior in parent groups |

### Tier 2 ICPs (fast follow)

| ICP | Persona sketch | Categories | Notes |
|---|---|---|---|
| **The clean-label parent** | Scans kids' snacks for MSG, artificial colors, preservatives; Ajinomoto anxiety is real in Indian households | MSG-free, Preservative/color-free, Seed-oil-free | Highly forwardable content; decide the stance: *inform*, don't fearmonger |
| **The expecting mother** | First pregnancy in a Western country; navigating both OB guidance and mother-in-law's food rules | Pregnancy-aware | Highest emotional stickiness; strongest disclaimer discipline required |
| **The gluten-avoider** | Diagnosed celiac or self-directed; needs maida/sooji/atta recognized, not just "wheat" | Gluten-free | Clean build; Indian-label vocabulary is the differentiator |
| **The metabolic manager** | 42-year-old with prediabetes or PCOS; needs sugar/carb reading, not just ingredient flags | Diabetes-aware, PCOS-aware | Requires the nutrition-panel engine (Phase 3) — different extraction + numeric thresholds |
| **The skincare reader** | Checks cosmetics for animal-derived, harsh, or unsafe ingredients incl. mercury/steroids in imported fairness creams | Skincare | Engine already exists; this is positioning work, not build work |

### Tier 3 (organic only — no dedicated build or marketing)

Satvik-deep, thyroid/goitrogen-aware, GERD, low-FODMAP, anti-inflammatory,
Mediterranean, paleo, alpha-gal, low-iodine, low-histamine, candida, corn-free.
Serve reactively via Claude's general knowledge if asked; promote to a tier only
if usage data demands it.

---

## 3. Flag lists — granular ingredients per category

These seed the **watchlist** (§6). Each entry is an ingredient-tag; the
content team owns this mapping the same way they own `prompts.js`. Names
include the Indian-label vocabulary Western apps miss.

### Vegetarian (base — default assumption for every new user)

| Flag | Hides as |
|---|---|
| Gelatin | gelatine, hydrolyzed collagen, kosher gelatin (still bovine/fish) |
| Rennet (animal) | "enzymes", "traditional rennet" in cheese |
| Carmine | cochineal, E120, natural red 4, crimson lake |
| Shellac | E904, confectioner's glaze, resinous glaze |
| L-cysteine | E920 (often hair/feather-derived) — breads |
| Isinglass | fish-derived fining agent — beer/wine |
| Lard / tallow / animal fat | shortening (unspecified), dripping |
| Fish derivatives | fish sauce, fish oil, anchovy (Worcestershire sauce), bonito |
| Meat stock | chicken/beef stock, broth powders, meat extract in instant noodles |
| Pepsin / lipase (animal) | cheese and whey processing |
| Vitamin D3 (lanolin) | fortified foods — *disclose, most veg users accept; vegan flag* |
| Omega-3 (fish) | fortified juices/breads |
| Bone char sugar | "natural charcoal-filtered" cane sugar (US) — strict-level only |

### Eggless (distinct from vegetarian — the Indian-specific gap)

| Flag | Hides as |
|---|---|
| Egg / egg white / yolk | albumin, ovalbumin, meringue |
| Lysozyme | E1105 (egg-derived) — cheeses |
| Egg lecithin | "lecithin (egg)" — vs. soy lecithin which is fine |
| Globulin, livetin, vitellin | processed-food binders |
| Mayonnaise / aioli | sauces, sandwich spreads |
| Albumen glazes | bakery items, pastry shine |

### Vegan (vegetarian + eggless + dairy + these)

| Flag | Hides as |
|---|---|
| All dairy | see Dairy-free list below |
| Honey | honey powder, mel |
| Beeswax | E901, glazing on candy/fruit |
| Lanolin / D3 from lanolin | fortified cereals, supplements |
| Whey / casein | protein bars, "vegetarian" cheese |
| Silk/pearl/kasturi derivatives | cosmetics crossover |

### Jain (vegetarian + eggless + these; strictness-leveled)

| Flag | Notes |
|---|---|
| Onion, garlic | incl. powders, dehydrated, onion/garlic salt, "natural flavors" risk |
| Potato, carrot, beet, radish, ginger, turnip | all root vegetables; fresh ginger vs. dried (sunth) varies by strictness |
| Asafoetida (hing) | compounded hing often on wheat/rice base — flag carrier, not hing itself |
| Honey | prohibited |
| Figs, multi-seeded fruits | strictness-dependent |
| Mushrooms, all fungi | prohibited |
| Yeast / fermented | strictness-dependent (strict avoids; moderate/flexible varies) |
| Root-derived starches | potato starch, tapioca — strictness-dependent |

### No Onion No Garlic (standalone overlay — Vaishnav, Swaminarayan, ISKCON, many Brahmin households)

| Flag | Hides as |
|---|---|
| Onion | onion powder, dehydrated onion, onion salt, fried onion |
| Garlic | garlic powder, garlic oil, roasted garlic flavor |
| "Natural flavors" / "spices" | opaque labels — return UNCERTAIN with reason |
| Chives, leeks, shallots, scallions | allium family — user-configurable whether included |

### Halal

| Flag | Hides as |
|---|---|
| Pork & derivatives | bacon bits, pork gelatin, lard |
| Gelatin (source unspecified) | assume non-halal unless certified |
| Alcohol / ethanol | vanilla extract, wine vinegar*, mirin, rum flavoring, beer batter |
| Animal rennet (non-halal slaughter) | cheeses |
| L-cysteine (hair-derived) | E920 in breads |
| E471 / E472 emulsifiers | mono-/diglycerides — animal source possible; UNCERTAIN unless specified plant-derived |
| Carmine | E120 — impermissible per several schools; disclose |
| Animal shortening | pastries, biscuits |

*Wine vinegar ruled permissible by some schools — disclose + note, don't hard-verdict.

### Vrat / fasting-friendly (seasonal overlay: Navratri, Ekadashi, etc.)

| Flag | Notes |
|---|---|
| Regular salt | only sendha namak (rock salt) permitted |
| Wheat, rice, all grains | only kuttu, singhara, rajgira, sama permitted |
| Lentils / legumes | prohibited during vrat |
| Onion, garlic | prohibited |
| Regular table spices | varies by family tradition — disclose |
| Alcohol-derived anything | prohibited |

### Dairy-free / Lactose-free (merged category, two strictness levels)

| Flag | Hides as |
|---|---|
| Milk / milk solids | skimmed milk powder, whole milk powder |
| Whey, casein, caseinate | protein bars, "non-dairy" creamers (casein!) |
| Lactose | tablets/capsules filler, processed meats |
| Ghee, butter, cream, malai | Indian sweets, biscuits |
| Paneer, khoya, curd | Indian packaged foods |
| Buttermilk, milk fat | chocolate, baked goods |

Lactose-free level: lactose-free-certified dairy OK. Dairy-free level: all of it flagged.

### Gluten-free

| Flag | Hides as (Indian vocabulary) |
|---|---|
| Wheat | atta, maida, sooji/semolina/rava, daliya, seitan, vermicelli (sevai), couscous |
| Barley | jau, malt, malt extract, malt vinegar, brewer's yeast |
| Rye | rye flour |
| Wheat starch / hydrolyzed wheat protein | processed foods, soy sauce |
| Oats | cross-contamination unless certified GF |
| Asafoetida (compounded) | hing on wheat base — the classic Indian GF trap |

### Nut & seed allergies (peanut / tree nut / sesame / soy) — zero-false-negative tier

| Category | Flags |
|---|---|
| Peanut | peanut, groundnut, arachis oil, peanut flour, moongphali; **"may contain" / shared-facility warnings always surfaced** |
| Tree nut | almond (badam), cashew (kaju), pistachio (pista), walnut (akhrot), hazelnut, marzipan, praline, nut oils/pastes; Indian sweets are a minefield — kaju katli, badam burfi |
| Sesame | sesame/til, tahini, gingelly oil, sesame oil (til ka tel) |
| Soy | soy lecithin (E322), soy protein, TVP, edamame, miso, tamari, soybean oil |

Allergy categories: cross-contamination warnings ("may contain", "processed in
a facility") are a **separate verdict tier**, always shown, never suppressed.

### MSG-free / Clean-label (Tier 2 — *inform, don't validate panic*)

| Flag | Hides as |
|---|---|
| MSG | E621, monosodium glutamate, Ajinomoto |
| Glutamate cousins | hydrolyzed vegetable protein, yeast extract, autolyzed yeast, E627, E631, E635 |
| Artificial colors | tartrazine E102, sunset yellow E110, carmoisine E122, allura red E129 |
| Preservatives | BHA, BHT, TBHQ, sodium benzoate E211, sulfites, nitrites/nitrates |
| Seed oils (opt-in flag) | sunflower, safflower, canola, soybean, corn, rice bran, palm |

Stance: report presence + one neutral evidence sentence. Never "avoid this" —
"contains X; some prefer to avoid it."

### Pregnancy-aware (Tier 2 — heaviest disclaimer discipline)

| Flag | Basis |
|---|---|
| Unpasteurized dairy / soft cheeses | medical consensus |
| High-mercury fish ingredients | medical consensus |
| Alcohol in any form | medical consensus |
| Excess caffeine / guarana | medical consensus (quantity-based — disclose mg) |
| Raw papaya / papain | medical + cultural; papain flagged |
| Sesame, saffron "heat" concerns | **cultural, not clinical — label as tradition, cite no evidence claim** |
| Artificial sweeteners | mixed evidence — disclose neutrally |

Every pregnancy response carries the medical disclaimer (reuse the
prescription-medicine disclaimer pattern).

### Skincare / cosmetics (existing engine, promoted)

| Flag | Why |
|---|---|
| Animal-derived: carmine, lanolin, collagen, gelatin, keratin | veg/vegan/Jain users |
| Mercury compounds | illegally present in some imported fairness creams — safety-critical |
| Steroids (clobetasol etc.) | same fairness-cream problem — safety-critical |
| Hydroquinone | regulated/banned levels vary by market |
| Parabens, SLS/SLES, phthalates, formaldehyde releasers | clean-label preference — inform-not-alarm stance |

### Diabetes / PCOS-aware (Phase 3 — nutrition-panel engine, not ingredient flags)

Reads Nutrition Facts, not ingredient lists: total sugar per serving, added
sugar, refined-flour position in ingredient order, maltodextrin/HFCS presence,
net-carb estimate. Numeric thresholds + always the medical disclaimer.

---

## 4. Product design — how the use cases work and link together

### The core loop (disclosure → signal → profile → verdict)

```
                        ┌─────────────────────────────────────────────┐
                        │                USER MESSAGE                  │
                        │   photo of label · photo of product front ·  │
                        │   typed question ("is X gluten free?")       │
                        └──────────────────┬──────────────────────────┘
                                           │
                          classify() — extracts intent AND
                          restriction_hints from phrasing        ← SIGNAL SOURCE 1
                                           │
                        ┌──────────────────▼──────────────────────────┐
                        │            INGREDIENT ENGINE                 │
                        │  extract ingredients (vision / search / text)│
                        │  tag each against WATCHLIST (§3 flag lists)  │
                        └──────────────────┬──────────────────────────┘
                                           │
                     ┌─────────────────────┴─────────────────────┐
                     │ profile known?                            │
                     ▼ NO                                        ▼ YES
        ┌────────────────────────┐              ┌────────────────────────────┐
        │  DISCLOSURE MODE        │              │  VERDICT MODE               │
        │  "Contains: gelatin     │              │  "❌ Not for you — gelatin. │
        │  (animal), MSG, milk    │              │  ⚠️ Also: may contain nuts" │
        │  solids"                │              │  (worst-case across all     │
        │                         │              │   active restrictions)      │
        └───────────┬────────────┘              └──────────────┬─────────────┘
                    │                                          │
                    ▼                                          ▼
        ┌────────────────────────────────────────────────────────────────────┐
        │            SOFT-ASK GATE (only when answer would change)            │
        │  controversial ingredient present + user stance unknown →           │
        │  "This has gelatin — dealbreaker for some. Flag it for you?"        │
        │  max 1/day · declines suppress re-asking · allergy flags first      │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │ yes                    ← SIGNAL SOURCE 2
                                        ▼
        ┌────────────────────────────────────────────────────────────────────┐
        │                        PROFILE STORE (§5)                           │
        │  restricted_ingredients (+provenance) → generalization ask when     │
        │  a restriction implies a category ("wheat thing, or Gluten-Free    │
        │  overall?") → confirmed_profiles                                    │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │
                                        ▼
                     next scan renders in VERDICT MODE — sharper answer,
                     which produces more scans, which sharpens the profile
```

**The linking principle:** disclosure works with zero knowledge; every
interaction can add knowledge; knowledge upgrades disclosure into verdict.
The product is never blocked on onboarding, and the profile is an
accelerator, not a prerequisite.

### Signal sources, ranked by strength

1. **Question phrasing** (free, explicit): "is this vegan?" *is* a declared
   restriction. `classify()` extracts `restriction_hints` alongside intent —
   no extra API call.
2. **Soft-ask confirmations** (explicit, prompted): yes/no on a flagged
   ingredient at a genuine decision point.
3. **Generalization asks** (explicit, category-level): after 1–2 confirmed
   restrictions on a category trigger, ask the category question directly
   rather than waiting for coverage across future scans.
4. **Customize Flow** (explicit, batch): WhatsApp Flow with checkbox groups —
   the manual override for people who'd rather just set it all at once.

### Use-case map

| Use case | Engine | Signal it produces | Signal it consumes |
|---|---|---|---|
| Label photo scan | vision → ingredient tags → disclosure/verdict | soft-ask confirmations | profile |
| Product-front photo | identifyProduct → Brave search → same pipeline | same | profile |
| Typed food question | text → same pipeline | **restriction_hints** (strongest) | profile |
| Barcode/UPC (new) | UPC lookup → cached ingredient list → same pipeline | same as scan; cheaper + faster | profile |
| Skincare scan | same pipeline, cosmetic watchlist | same | profile (veg/vegan/Jain crossover) |
| "Explain the flag" | cite ingredient + rule + source | trust; reduces wrong-decline of soft-asks | verdict context |
| Safe list ("show my safe products") | reads scan_history for past ✅ verdicts | re-engagement | profile + scan history |
| Weekly digest (opt-in) | scheduled cron → summarize scan_history → approved template send | re-engagement + forwardable summary | scan history + profile |
| Customize Flow | WhatsApp Flow, checkbox groups | full profile batch-set | current profile (blank-open v1) |
| Show/edit restrictions | text command, always available | corrections ("forget gluten") | profile |
| Profile sharing (spouse/caretaker) | "share my profile" → invite link → linked number scans on their behalf ("checking for Anish") | **new-user acquisition** — every share onboards a phone number | linked profile (read-only for delegate) |
| Vrat mode (seasonal) | same pipeline + vrat watchlist, auto-offered near Navratri/Ekadashi via calendar | seasonal overlay adoption | calendar + profile |
| Fasting/tithi/sunset/restaurant (existing) | unchanged, gated to religious-overlay users | — | overlay |
| Nutrition-panel reading (Phase 3) | new extraction branch + numeric thresholds | health-profile hints | health profile |

### Journey gating

Existing Jain journeys (tithi, pachkhan, sunset, restaurant) stay intact but
only claim messages when the user's religious overlay warrants them. Everyone
else gets the lean core: `food | skincare | customize | city_update |
profile_update | greeting | offtopic`.

### 4.5 Interaction design principles (spec-level — the PRD inherits these as requirements)

On WhatsApp the entire UI is the next message bubble. Every message must earn
its send; the verdict must be readable from the notification preview alone.

**Message anatomy — fixed verdict grammar, never violated:**

```
❌ Not for you — contains gelatin (animal-derived)
⚠️ Also: may contain tree nuts (shared facility)

Parle-G Gold · checked against: Vegetarian, Nut allergy
Reply "why" for details · "menu" for options
```

- Line 1 is the whole answer: symbol + verdict + the one deciding ingredient.
- Symbol grammar: ✅ safe · ❌ not for you · ⚠️ caution/cross-contamination ·
  ❓ uncertain. No decorative emoji.
- **"Checked against" on every verdict** — trust receipt + continuous profile
  transparency (a wrong profile is noticed in one scan, not weeks) + delegate
  disambiguation for free (`checked for: Anish (Jain, strict)`).
- Footer rotates ONE contextual hint max. Never a menu dump.

**The interrogation budget — one global ask queue:**

Soft-asks, generalization asks, customize nudges, digest opt-in, strictness
and share confirmations all draw from ONE budget: **max one question per
session, never before the user's answer.** Priority when queued:
1. Safety-critical (allergy-tier flag confirmation)
2. Generalization ask (asking it retires future asks)
3. Everything else — waits days, not turns

A batched picklist/Flow counts as ONE ask regardless of ingredients covered —
the budget limits interruptions, not data points.

**Capture escalation ladder (multi-flag scans):**

| Situation | Primary mechanism | Always also honored |
|---|---|---|
| 1 flagged ingredient | Reaction hint ("react 👍 and I'll flag gelatin always") or 3-button ask `[Yes] [No] [Just this once]` | typed reply |
| 2 flagged | Parallel fire-and-forget button messages, one per ingredient — tap what matters, silence = soft decline | typed reply |
| 3+ flagged | Mini-Flow, single screen, checkboxes for THIS scan's flags only + "None of these" (batch-decline writes declined_asks for all) | typed reply |
| Allergy-tier flag | Dedicated solo button ask — never one checkbox among lifestyle flags | typed reply |
| Anytime | — | free-text declaration/correction ("but I eat eggs" → profile edit + corrected verdict re-issued) |

Never serialize what you can batch; never batch what's safety-critical.
Mini-Flows take screen data in the send payload (`flow_action_payload`) — no
encrypted data-exchange endpoint needed; that infra is only required for
pre-filling from stored state.

**Structured UI is an accelerator over a conversational floor, never a
gate.** Every capture moment must also resolve via typed text (incl. Hinglish
— "gelatin haan, baaki theek hai") because text is the only input surface
guaranteed on every client version, in every language. Incoming reaction
webhooks (currently dropped as noise) become an input channel: lowest-fatigue
single-bit confirmation WhatsApp has.

**First-scan check order (unprofiled user):** vegetarian status takes
precedent — the line-1 verdict is always the veg/non-veg call (gelatin,
rennet, carmine, animal-derived). Then disclose, in order: gluten → peanut →
onion/garlic → egg → dairy. This is the default watchlist ordering for every
scan until a profile sharpens it.

**The transcript is a surface — always end on strength.** Whatever is last
on screen when a user reopens the chat (or shows a friend) is the product
pitch. No interaction may END on a question, an error, an apology, or
housekeeping: after any ask is resolved, cancelled, or expired, the final
message in the exchange is the verdict/answer restated clean. Errors and
UNCERTAINs close with the next action, never with the failure.

**First-run: earn the scan before explaining anything.**

```
Namaste 🙏 Send me a photo of any food label —
I'll tell you what's really in it.
```

No community question, no strictness picker, no feature list. Disclosure-first
means full value on message one; onboarding IS the first scan.

**…then ONE diet question, immediately after the first verdict.** Diet is
identity, not a discovered preference — a user knows she's vegetarian; she
doesn't need six days of inference to be told. Right after the first scan
delivers value, the session's one ask is the diet picklist (Vegetarian /
Eggetarian / Vegan / Jain / No onion-garlic / Halal / Swaminarayan /
Non-veg / Skip for now). Sharp verdicts start from scan two, not week two.
"Skip" falls back to the full progressive path with no re-nagging. The
inference engine's real job is what no upfront question captures: layered
restrictions (allergies, lactose, kids' flags) and per-family nuance.
**Every picked diet is a template, never a cage** — the confirmation
teaches customization in the same breath ("If your family's practice
differs — like eating potatoes — just tell me"), and all variance-point
asks and overrides apply to picked diets exactly as to inferred ones.

**Mode changes are announced once, then silent:**

```
Got it — you're set as Gluten-Free. From now on every answer is
checked against that automatically. Reply "my profile" anytime
to see or change it.
```

**Decided UX rules (from the design audit):**

- Flows are always sent **prefilled with current stored state** via
  `flow_action_payload` (initial screen data at send time needs NO
  data-exchange endpoint — that infra is only for mid-flow server
  roundtrips). Blank-open full-replace is never shipped.
- **Profile fine-tuning is structured-first, not typed.** Each profile has a
  curated set of *variance points* — the few tags real families genuinely
  diverge on (Jain: root veg, fresh ginger vs. sunth, honey,
  yeast/fermented, figs/multi-seed, Paryushana leafy-veg; content-team
  owned). Two capture moments, no typing: (a) contextual two-button ask when
  a verdict hinges on a variance-point tag ("contains potato — for you?
  [Avoid] [Fine]"), drawn from the ask budget; (b) a one-screen fine-tune
  mini-Flow (~6 checkboxes, prefilled with strictness defaults) offered once
  immediately after profile confirmation, and reachable later via `menu`.
  Typed corrections remain the floor, never the plan.
- **Profile = template ± overrides.** `ingredient_overrides`
  ({tag, action: allow|block, source, ts}) layer on the profile's expanded
  tag set; explicit override always beats profile default and survives
  strictness/profile changes. Verdict receipt shows deltas ("checked
  against: Jain (strict) · your rules: potato ok"). `allow` on an
  allergy-tier tag requires one explicit confirmation before any warning
  relaxes. This caps the strictness-level explosion — three levels + deltas
  instead of ever more levels.
- ❓ UNCERTAIN always names its reason + one next action ("'natural flavors'
  isn't specified — want me to check the manufacturer's site?").
- Scanning-state reaction: 🔍 while working (existing reaction plumbing), so
  latency reads as effort, not silence.
- Delegate switches are sticky (until switched back or 24h) and visible in
  the "checked for:" line.
- Generalization ask fires after TWO independent confirmations, not one —
  psychic-after-one-signal reads creepy and tanks accept rates.
- No proactive customize-flow nudge — that's the survey sneaking back in.
  `menu` command (a ≤10-row list message — the case list messages are right
  for) carries discoverability, plus the rotating footer hint.
- Digest: skip any week with <3 scans; one-tap "stop digest" in every send.
- Share hook appended only to high-surprise verdicts ("your 'vegetarian'
  cheese has animal rennet") — surprise is the forwarding trigger, not ✅.

**Additional WhatsApp mechanisms on the map:**

- **Annotated image verdicts** (Phase 2+): send back the user's label photo
  with flagged ingredients highlighted, verdict overlaid, brand link burned
  in — the strongest form of the forwardable-verdict growth mechanic.
  Real build (card renderer on Workers); on the map, not in Phase 1.
- **CTA-URL button → self-hosted profile editor**: the pragmatic fallback if
  Flow registration/review or the prefill endpoint becomes a bottleneck —
  one-time-token link, prefill trivial, no Meta review. Breaks
  WhatsApp-native purity; hold as escape hatch, not plan of record.
- **Voice-note input**: transcribe → same text pipeline. Widens access for
  the voice-note-first slice of the demographic; restriction-hint mining
  works identically on transcribed speech.

---

## 5. Profile storage

One row per phone number (extends today's `users` table), designed so every
stored restriction carries **provenance** — where it came from, when, and how
confident we are:

```
users
  phone_number          (PK, existing)
  acquired_via          organic | share_invite | org_link | campaign_<slug>
                        (stamped at createUser from the entry point / invite
                         token; the "was it referral?" answer, and the join
                         key for channel-based analytics)
  base_diet             vegetarian | eggetarian | vegan | non_vegetarian
                        (default vegetarian; prompt behavior defaults veg-safe
                         when unset, non-veg always selectable)
  religious_overlay     jain | satvik | halal | swaminarayan | nong | none
  overlay_strictness    strict | moderate | flexible | null
  seasonal_overlay      vrat | null            (auto-expires via calendar)
  health_profiles       string[]               (phase 3: diabetes, pcos, pregnancy)
  restricted_ingredients jsonb[]:
      { tag: "gelatin",
        source: "question_hint" | "soft_ask" | "flow" | "generalization",
        confirmed_at: timestamp,
        last_reinforced: timestamp }           ← decay: re-affirm after 6–12 mo idle
  ingredient_overrides  jsonb[]:               ← per-user deltas on the profile template
      { tag: "potato", action: "allow" | "block", source, ts }
      effective_restrictions = expand(profile, strictness) ± overrides;
      explicit override beats profile default, survives profile changes
  confirmed_profiles    string[]               (category level, only ever set
                                                after explicit user "yes")
  declined_asks         jsonb[]:
      { tag, declined_at }                     ← suppresses re-asking (cooldown)
  pending_action        (existing mechanism — gains needs:
                         restriction_confirm, profile_predict_confirm, diet_pick)

scan_history                                   ← one row per scan/question
  id, phone (FK → users)
  scanned_at            timestamp
  input_kind            label_photo | product_front | barcode | text_question
  product_name          text | null              (from identifyProduct / UPC)
  upc                   text | null
  flagged_tags          string[]                 (watchlist hits, e.g. ["gelatin","msg"])
  verdict               safe | not_safe | uncertain | disclosure_only
  profile_snapshot      string[]                 (active restrictions at scan time —
                                                  so history stays interpretable
                                                  after the profile changes)
  retention: rolling window (e.g. 12 months), wiped by delete-me

  Serves four features from ONE table: safe-products list, weekly digest,
  passive profile-signal logging (phase 1), and barcode verdict caching
  (aggregate popular UPCs across users → community cache).

profile_links                                  ← spouse/caretaker sharing
  owner_phone           FK → users             (whose restrictions apply)
  delegate_phone        FK → users             (who is scanning on their behalf)
  label                 text                   ("Anish", "Mom", "Priya")
  role                  viewer                 (v1: delegate reads owner's
                                                profile for verdicts; only the
                                                owner edits their own profile)
  created_at, revoked_at
```

**Profile sharing (spouse / caretaker).** A user can share their profile with
another WhatsApp number: "share my profile with +1…" (or forward Samta's
invite message). The delegate's scans can then run against the linked
profile — "checking for Anish" switches the active profile for that scan (or
per-session), reusing the same active-profile resolution the household model
will need later. Design rules:

- **Consent is two-sided:** the owner initiates; the delegate confirms before
  the link activates; either side can revoke ("stop sharing with…").
- **Delegates read, owners write.** A delegate's soft-ask confirmations never
  mutate the owner's profile — signal learned from a delegate's scan is
  discarded or attributed to the delegate's own profile, never the owner's.
- **Delegate default vs. explicit switch:** a delegate with no profile of
  their own defaults to the linked profile; a delegate with their own profile
  must name the switch ("for Anish") — never silently guess whose restrictions
  apply, a wrong guess on an allergy profile is a safety failure.
- Restriction lists are health/religious data — links are per-number, no
  public URLs; sharing surface is WhatsApp-native only.

Rules carried over from today's architecture, unchanged because they're right:

- **Supabase is source of truth, KV is cache.** `updateUser` writes Supabase
  then merges KV — never KV-only.
- **Inference never silently activates.** `confirmed_profiles` is only written
  after an explicit user yes. A wrong silent inference hides safe food from
  someone — worse than asking one extra question.
- **`readPending()` null = start fresh** — same corruption-tolerance discipline.
- **Prompt cache structure survives:** Block 1 stays static/cached (core
  identity + verdict format + full watchlist rules); Block 2 composes the
  user's active restriction blocks dynamically.

Open item (deliberately unresolved): **shared-phone households.** One number,
multiple eaters. V1 ships single-profile-per-number with the known limitation
documented; the `restricted_ingredients` provenance structure is
forward-compatible with a `profiles` sub-table later ("checking for Priya").

---

## 6. Costs

Current stack at pilot scale runs ~$0.31/month. Projected per-user economics
at scale:

| Component | Cost driver | Estimate |
|---|---|---|
| Claude (Sonnet, cached) | ~2–4K tokens/scan; Block-1 cache absorbs the static watchlist | ~$0.003–0.01 per scan; heavy scanner (20 scans/mo) ≈ $0.06–0.20/mo |
| Claude vision (label photos) | image tokens dominate | included above; product-front + Brave path adds one search call |
| WhatsApp Cloud API | service conversations (user-initiated) are free; only template-initiated re-engagement costs | ~$0 for core loop; budget only for proactive nudges |
| Cloudflare Workers + KV | free tier holds to ~100K req/day | $0 → $5/mo paid plan at scale |
| Supabase | free tier → $25/mo Pro at ~thousands of MAU | $0 → $25/mo |
| Brave Search API | product-front lookups only; barcode path (below) reduces this | free tier → ~$5/mo |
| UPC database (new) | OpenFoodFacts is free; commercial UPC APIs if coverage gaps hurt | $0 to start |

**Ballpark:** 1,000 MAU averaging 8 scans/month ≈ **$25–80/month** Claude +
$25 Supabase + minor rest — order of **$50–120/month all-in**, i.e. roughly
$0.05–0.12 per monthly-active user. The barcode fast-path (cache verdicts per
UPC per profile-combo in KV) is the biggest cost lever: repeat scans of known
products become near-free KV hits, and popular products get community-cached.

Guardrails already built: per-user rate limit, daily spend cap in KV,
Anthropic billing alert as backstop. Keep all three.

---

## 7. Growth & virality

The product has a natural viral primitive: **the verdict is a forwardable
artifact.** Someone who gets "❌ contains gelatin" forwards it to the family
group — that's how this demographic already shares food warnings. Build for
that:

1. **Shareable verdict footer** (exists: `BOT_WA_LINK` → isitjain.us —
   generalize the domain/brand for the wider audience). Every verdict is an ad
   that arrives with built-in trust because a family member sent it.
2. **Family-group mechanics.** "Forward any label photo from your family group
   to Samta" — the aunties' food-warning chain-message culture, but verified.
   A `check for my family` share card after strong verdicts.
3. **Seasonal spikes as campaigns.** Navratri/Ekadashi (vrat mode),
   Paryushana (Jain), Ramadan (halal): pre-built moments when whole
   communities suddenly need ingredient checking at once. Auto-offer the
   seasonal overlay via the calendar infra that already exists.
4. **Trust-network distribution (B2B2C), per category** — the tier mapping:
   - Temples/mandirs (BAPS, ISKCON, Swaminarayan sabhas) → veg/NONG/vrat/Jain
   - Mosques & Islamic centers → halal
   - City-level "Indian Moms of ___" groups → allergy + clean-label
   - South Asian health nonprofits & fairs → lactose, diabetes, PCOS
   - Indian OB-GYNs/doulas → pregnancy
5. **Weekly digest as a forwardable artifact (opt-in).** "This week: 14
   products scanned, 3 flagged — gelatin was your top concern. 2 safe swaps:
   …" — a summary people forward to the family group the same way they
   forward verdicts. Strictly opt-in (it's a paid template send outside the
   24-hour window, and unrequested weekly messages are the nagging posture we
   designed away from); the digest's last line is the share hook.
6. **"Did you know" content engine.** The lactose-genetics angle ("most South
   Asians are lactose intolerant — here's how to check"), the compounded-hing
   gluten trap, the mercury-in-fairness-creams warning: each is a
   WhatsApp-forwardable fact that ends in "scan yours: [link]".
7. **Profile sharing as an acquisition loop.** Every spouse/caretaker share
   (§5) onboards a new phone number with immediate utility — the delegate
   arrives with a working profile on day one, skipping cold-start entirely.
   The invite message is itself the pitch: "Anish shared their dietary profile
   with you — send me any label photo and I'll check it for them."
8. **Group-chat presence (later).** Samta as an addable member of family
   groups answering @-mentions. High-leverage, but hold until 1:1 UX is tuned.

### Top-of-mind & activation

WhatsApp forbids push (paid templates, spam risk) — so top-of-mind comes
from **placement, rhythm, and other people**, not notifications:

1. **Physical placement at the decision point** — fridge-magnet / pantry
   QR ("Is it safe? Ask Samta") distributed at temple events and community
   fairs; the scan moment lives in the kitchen and the grocery aisle.
2. **Teach the pin, once** — after the first successful week, one footer
   hint: "pin this chat." A pinned chat is a permanent home-screen slot.
3. **Festival calendar triggers (opt-in)** — the calendar infra
   generalizes: "Navratri starts Thursday — want vrat-checking on?"
   Festivals are when whole communities re-need checking at once.
4. **WhatsApp Channel for content, 1:1 for answers** — "did you know"
   content ships on a Samta Channel (no template cost, no spam exposure,
   ambient presence); every post ends "scan yours."
5. **Forwards are the notifications we don't send** — forwarded verdicts
   and digests re-surface Samta to dormant users via family groups.

**Activation hypothesis (to validate, not hardcode): 3 scans across ≥2
distinct days in week one.** Separate days matter more than count — three
scans in one grocery trip is curiosity; a self-initiated return on day 4
is a habit. Instrumented via `scan_history`; retention curves decide the
real threshold. Each scan has a designed job: scan 1 = value + diet set
(P1-39); scan 2 = first personalized verdict, ideally with a surprise;
scan 3 = self-initiated return.

**Guided discovery, NOT gamification.** No points, streaks, or badges —
an elder doesn't give XP, and streaks punish the healthy (need-based)
usage pattern. Instead:
- **The Pantry Check** — after the diet is set: "Do a quick 3-item pantry
  check — one snack, one sauce, one brand you've always trusted. Most
  families find at least one surprise." The trusted-brand item is where
  surprise verdicts (and forwards) live.
- **Completion = a report, not a badge** — "Pantry check done ✅ — 3
  checked, 1 flagged" + kitchen summary; also the moment to teach the pin.
- **Curiosity chaining** — each verdict's single footer hint tees the next
  specific target ("sauces are where onion-garlic hides — check one next").
- **Family surprise loop** — "forward this — see whose snack fails":
  competition lives between relatives, never in Samta's own tone.

**North-star metric:** weekly returning scanners (not signups). Trust product
→ retention is the whole game. Guardrail metric: soft-ask decline rate (rising
declines = we're nagging).

**Metrics spec** (extends the existing `events` table — every handled message
already logs one row; add the missing dimensions):

| Metric | Dimensions to cut by |
|---|---|
| DAU / WAU / weekly returning scanners | acquisition source (`acquired_via`), profile, base diet, city/country |
| Scans per user per week | input kind (label / front / barcode / text), profile |
| Verdict mix (✅/❌/⚠️/❓) | profile, restriction — a rising ❓ rate per category = watchlist gap |
| Ask funnel: shown → answered → accepted | ask type (soft-ask / generalization / picklist), restriction |
| Referral loop: shares sent → delegates activated | owner's profile, `acquired_via` of the new user |
| Time-to-profile (first message → confirmed profile) | acquisition source, entry category |

Maybe-later (parked): tithi/festival-calendar cohorting of activity spikes.

---

## 8. Expansion strategy

**Phase 1 — Land (months 0–3):** Disclosure-first engine + Tier-1 watchlists
(veg, eggless, NONG, Jain, halal, dairy, gluten, nut allergies). Question-hint
mining. Soft-asks (allergy-tier first, 1/day cap). Show/edit restrictions
command. Barcode fast-path. `scan_history` table from day one (four later
features depend on it). Keep existing Jain journeys gated. Generalize brand
link.

**Phase 2 — Expand (months 3–6):** Customize Flow (WhatsApp Flow, blank-open
v1). Generalization asks + confirmed profiles. Clean-label watchlist
(inform-stance). Skincare promoted to first-class. Vrat seasonal mode.
Safe-products list. Weekly digest (opt-in, approved template). Profile
sharing (spouse/caretaker links + invite loop). Temple/mosque/parent-group
distribution push.

**Phase 3 — Deepen (months 6–12):** Nutrition-panel engine (diabetes, PCOS,
pregnancy) with disclaimer discipline. Household profiles ("checking for
Priya"). Menu-photo scanning. Annotated image verdicts (§4.5). Voice-note
input. Group-chat presence. Hindi/Gujarati-first response polish
(multi-language already exists — make it a marketed feature).

**Phase 4 — Optionality (12+ months):** B2B2C white-label for community orgs
(own WhatsApp number, own rule-set, shared infra — the multi-tenant door the
architecture keeps open). India-market entry (different brands/labels/UPC
coverage — a separate product decision, not a default). API for Indian grocery
e-commerce (Weee!, Patel Brothers online, Quicklly) as a certification layer.

**Monetization posture:** stay free/donation through Phase 2 (trust-building
is the moat; costs are trivially low). Phase 3+: freemium (unlimited scans
free; household profiles + health engine as premium ~$2–3/mo), and/or
community-org sponsorship ($50–100/mo per org white-label). Never ads, never
selling scan data — instant trust death for this exact audience.

---

## 9. Risks & stances (decided in iteration — carried into PRD)

| Risk | Stance |
|---|---|
| Pregnancy category liability | Medical-consensus flags vs. cultural traditions explicitly labeled as such; disclaimer on every response; last to ship in its tier |
| MSG/seed-oil scientific credibility | Inform-not-validate: "contains X; some prefer to avoid" — never "avoid this" |
| Allergy false negatives | Zero-tolerance tier: cross-contamination warnings always surface; UNCERTAIN whenever label is ambiguous; never guess |
| Soft-ask fatigue | Ask only when the answer changes the verdict; 1/day cap; declines suppress; strictness-flow commit history is the cautionary tale |
| Shared phones corrupt profiles | Known v1 limitation, documented; provenance schema is forward-compatible with household profiles |
| Delegate scans against the wrong profile | Never silently guess whose restrictions apply: delegates with their own profile must name the switch ("for Anish"); delegate confirmations never mutate the owner's profile |
| Profile sharing leaks sensitive dietary/health data | Two-sided consent (owner initiates, delegate confirms), either side revokes, WhatsApp-native links only — no public URLs |
| Scan history is behavioral dietary data | Rolling retention window (12 mo), wiped by delete-me, never sold or shared; digest strictly opt-in |
| **Platform dependence on Meta/WhatsApp** (number ban, template rejections, policy/pricing changes — existential) | Never let growth tactics look like spam to Meta's classifiers (no unsolicited sends, digest opt-in); keep the web presence alive as a re-acquisition channel; profile-export capability so users are portable; monitor quality rating in Meta Business Manager |
| Inconsistent repeat verdicts destroy trust ("scanned it twice, got two answers") | Verdict consistency cache: same product + same profile → same verdict (PRD P1-29e, Phase 1) |
| Allergy ✅ treated as absolute by users | Mandatory self-check line on every allergy-tier verdict incl. ✅ (PRD P1-29b) |
| Wrong inferred profile | Never activates without explicit confirmation; "show/edit my restrictions" is a launch requirement, not a nice-to-have |
| WhatsApp Flow client support | Text-numbered fallback path required (list-message fallback bug is the precedent); §4.5 conversational floor guarantees every capture works via typed text |
| Cumulative ask fatigue across features | One global ask budget (§4.5): max one question per session, priority-queued, batches count as one ask |
