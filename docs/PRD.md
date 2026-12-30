# PRD — Gut Checked Ingredient-Intelligence Pivot

> Companion docs: `BUSINESS_PLAN.md` (why / market), `ARCHITECTURE_AUDIT.md`
> (current code state). This doc is the build spec: requirements carry IDs
> (`P1-x` = Phase 1), each feature ends in testable acceptance criteria.
> Interaction rules in BUSINESS_PLAN §4.5 are requirements here, not guidance.

---

## 1. Summary & goals

Gut Checked pivots from a Jain-only religious assistant to an ingredient-safety
checker for Indian-diaspora adults (20s–40s) on WhatsApp. Vegetarian is the
default lens; religious overlays (Jain, halal, NONG, Swaminarayan, satvik),
allergies, and lifestyle flags layer on top. The product works with zero
onboarding (disclosure mode) and progressively learns each user's
restrictions from how they ask and what they confirm (verdict mode).

**Phase 1 goals (this PRD's build scope):**

1. Any new user gets a useful answer on their **first** message with zero
   profile questions asked first.
2. The product learns restrictions from question phrasing and flag
   confirmations, and converts them into a confirmed profile via picklist —
   never by silent inference.
3. Existing Jain users keep every feature they have today, unchanged.
4. Every scan, ask, and confirmation is logged well enough to tune
   thresholds in Phase 2 from real data.

**Removed from the product entirely (decisions, not deferrals):**
vrat mode, WhatsApp Channel (revisit post-launch).
Pachkhan/fasting menu is KEPT (gated to religious-overlay users, P1-60).

**Non-goals for Phase 1:** WhatsApp Flows, profile sharing, weekly digest
(lower priority — the in-session kitchen report P1-56 replaces it for
now), household profiles,
annotated image verdicts, voice notes, barcode *database* integration beyond
OpenFoodFacts lookup, monetization. (Phases 2–3, §8.)

**North-star metric:** weekly returning scanners.
**Guardrail:** soft-ask decline rate (rising = nagging).

---

## 2. Users

See BUSINESS_PLAN §2 for full ICPs. Phase 1 serves:

- **Default vegetarian** (largest; veg verdict is line 1 of every scan)
- **Observant traditional** (Jain/Swaminarayan/NONG/satvik — existing base;
  full feature retention required)
- **Gluten-allergic (celiac)** — safety-tier; Indian-label vocabulary
  (maida/sooji/atta, compounded hing) is the differentiator. (Halal
  swapped to Tier-2 fast-follow by decision; category + flag list still
  built in Phase 1, distribution push deferred.)
- **Lactose-intolerant** (often undiagnosed)
- **Allergy parent** (peanut/tree-nut/sesame/soy — zero-false-negative tier)

---

## 3. Phase 1 feature specs

### F0 — Engineering prerequisites (no user-visible change)

- **P1-01** Extract keyword early-exits from `worker.js` into
  `src/commands.js` (delete flow, reminders keywords, help/greeting,
  details). `worker.js` returns to dispatch-only. No behavior change;
  existing tests pass unmodified.
- **P1-02** Generalize `src/strictness.js` into:
  - `src/watchlist.js` — ingredient-tag dictionary, category trigger sets,
    per-profile variance points, picklist cluster→rows table. Content-team
    owned (same model as `prompts.js`).
  - `src/profiles.js` — profile templates and
    `effectiveRestrictions(user) = expand(profile, strictness) ± overrides`.
  - `strictness.js` remains as the Jain template's internals; its exports
    are re-routed through `profiles.js`. Existing strictness tests keep
    passing (they are the refactor's safety net).
- **P1-03** Migration `005_profiles.sql` (both Supabase projects — prod AND
  staging):
  ```
  users + base_diet            text  default 'vegetarian'
        + religious_overlay    text  default null   -- jain|satvik|halal|swaminarayan|nong
        + overlay_strictness   text  default null
        + restricted_ingredients jsonb default '[]'
        + ingredient_overrides jsonb default '[]'
        + declined_asks        jsonb default '[]'
        + confirmed_profiles   jsonb default '[]'
        + acquired_via         text  default 'organic'
  ```
  Backfill: existing `community='jain'` → `religious_overlay='jain'`,
  `overlay_strictness=strictness`, `base_diet='vegetarian'`.
  **Column drops** (migration `007`, Phase 2, after backfill verified in
  prod): `community` (→ religious_overlay), `strictness`
  (→ overlay_strictness), `observance` (stale, unused by any journey).
  **Explicitly KEPT: `history_1_q/a … history_3_q/a`** — last-3 Q/A
  context survives the pivot so mistypes recover ("no I meant paneer"
  works because Claude sees its own previous answer). `message_count`
  kept (analytics + nudge thresholds).
- **P1-04** Migration `006_scan_history.sql`: table per BUSINESS_PLAN §5
  (id, phone, scanned_at, input_kind, product_name, upc, flagged_tags,
  verdict, profile_snapshot). 12-month retention; wiped by `deleteUser`.

**Acceptance:** all 257 existing tests pass after P1-01/02; a Jain user's
verdict for a gated ingredient (e.g. potato at moderate) is byte-identical
before and after the refactor on staging.

---

### F1 — Watchlist + Tier-1 flag lists

The tag dictionary and category definitions that every other feature reads.

- **P1-10** Tags implement BUSINESS_PLAN §3 Tier-1 lists: vegetarian-base,
  eggless, vegan, Jain, NONG, halal, dairy/lactose, gluten, peanut,
  tree-nut, sesame, soy, gelatin, alcohol-derived. Indian label vocabulary
  included (maida/sooji/atta, kaju/badam/pista, khoya/malai/ghee, til,
  compounded hing).
- **P1-11** Each tag carries: `id`, `aliases[]`, `category[]`,
  `tier: 'allergy' | 'religious' | 'lifestyle'`, `veg_status`
  (animal-derived / possibly-animal / plant).
- **P1-12** Each category carries: `triggers[]` (tags),
  `discriminators[]` (the subset of triggers that separate this category
  from its neighbors — dairy splits vegan/vegetarian, root veg splits
  Jain/NONG, pork/alcohol point halal), `min_confirmed`, picklist rows for
  the cluster→rows table, variance points (Jain per BUSINESS_PLAN §4.5).
  Discriminators drive the ask timing (P1-40): the category question fires
  as soon as confirmed flags cover the discriminator threshold.
- **P1-13** Allergy-tier categories: "may contain" / shared-facility text is
  a distinct tag (`cross_contamination:<allergen>`) that always surfaces as
  ⚠️ and is never suppressed by any profile or override.
  A declared allergy may be set to warn only for these lines (a ⚠️ line,
  not a ❌) — see the P1-82 exception.

**Acceptance:** unit tests — every alias resolves to its tag; every category
trigger references an existing tag; no tag is orphaned (belongs to ≥1
category); compounded-hing carries both `gluten` and its hing identity.

---

### F2 — Verdict engine: structured tagging + renderer

- **P1-20** The existing single Claude call in `rebuild-food.js` returns,
  alongside prose, a structured block:
  `INGREDIENTS_JSON: [{name, tag|null, confidence}]` parsed by a tolerant
  parser (malformed JSON → prose-only fallback, never a dropped reply).
  Tagging authority: watchlist dictionary first; Claude's judgment only for
  ingredients not in the dictionary.
- **P1-21** New `renderVerdict()` in `src/verdict.js` (grows out of
  `verdictFooter`) owns the §4.5 message anatomy:
  - Line 1: symbol + verdict + deciding ingredient. Symbols exactly
    ✅ ❌ ⚠️ ❓ — no decorative emoji.
  - "checked against:" receipt line on every verdict, listing the active
    effective profile (or "no diet set — showing everything notable").
  - Footer rotates at most ONE contextual hint.
- **P1-22** Disclosure mode (first scan, and thereafter only for users who
  skipped the diet ask): report notable ingredients in first-scan order —
  **veg status first, then gluten → peanut → onion/garlic → egg → dairy**.
  No SAFE/NOT-SAFE claim beyond the veg call. With the P1-39 post-scan
  diet ask, most users leave disclosure mode within their first session.
- **P1-23** Verdict mode (confirmed profile / any restrictions): worst-case
  across all effective restrictions; ❌ names the specific ingredient AND
  which restriction it violates.
- **P1-24** ❓ UNCERTAIN always names its reason + one next action.
- **P1-25** "why" reply within 24h of a verdict returns the explanation:
  ingredient → rule → source (uses existing history mechanism).
- **P1-26** Every scan writes one `scan_history` row (deferred, mirrors the
  existing history write; never blocks the reply).
- **P1-27** Image-scan reaction changes 👍 → 🔍 while processing.
- **P1-29a Prepared-food photos** (third image branch): a photo that is
  cooked/plated food, not a package → honest best-effort: identify the
  dish, list its TYPICAL notable ingredients, always ❓-tier ("ask the
  cook"), never ✅/❌. This is a common case for the target user, not an
  edge case.
- **P1-29b Allergy self-check line**: any verdict involving an allergy-tier
  tag — INCLUDING ✅ — carries "For allergies, always double-check the
  printed label yourself." Same non-negotiable status as the medicine
  disclaimer.
- **P1-29c Typed brand-name grounding**: a text food question naming a
  likely branded product routes through the same search grounding as
  Branch B before Claude answers — typed questions must not be less
  grounded than photographed ones.
- **P1-29e Verdict consistency cache**: same product identity + same
  effective profile → same verdict (KV, keyed on product/UPC +
  profile-hash). Re-scanning a product must not produce a different
  answer — this is a trust requirement, which pulls the product-cache
  fast-path from Phase 2 into Phase 1.
- **P1-29f UPC/barcode text fast-path (pulled into Phase 1 — cost & speed).**
  When a scan resolves a UPC/barcode, look ingredients up as TEXT from
  OpenFoodFacts BEFORE any vision-extraction Claude call; a hit skips the
  most expensive call the product makes (image → Claude) entirely and goes
  straight to tagging + `renderVerdict()`. This is the single biggest
  cost+latency lever in the scan path (vision calls dominate spend), and it
  also SHRINKS F8's ROI — if UPC covers a meaningful share of packaged
  scans, the multi-week Haiku extraction swap matters less, so this is
  prototyped/measured BEFORE committing F8's sequencing. Miss → fall through
  to today's image path unchanged. Cache OpenFoodFacts responses in KV
  (community cache, keyed by UPC) so a product is looked up once across all
  users. Allergy-tier stance unchanged: OpenFoodFacts text is tagged in code
  against the dictionary exactly like extracted text; low-confidence/missing
  data → the same "double-check the printed label" discipline, never a
  best-effort guess.
- **P1-28** Transcript-ends-on-strength (§4.5): no exchange terminates on a
  question, error, or housekeeping message; asks are appended after the
  verdict, never sent instead of it.

**Acceptance:** label photo with gelatin+MSG to a fresh user → line 1 is the
veg call naming gelatin; receipt line says no diet set; exactly one message;
`scan_history` row exists with both tags. Same photo to a confirmed-vegan
user → ❌ naming gelatin and Vegan. Malformed INGREDIENTS_JSON from Claude →
user still receives the prose verdict (fallback path test with mocked fetch).

---

### F3 — Signal capture: hints, soft-asks, ask queue

- **P1-30** `classify()` additionally returns
  `params.restriction_hints: [{tag|category, source_phrase}]` from question
  phrasing ("is this vegan?", "does this have gelatin?", "isme pyaz hai?").
  Hinglish patterns for Tier-1 categories are explicit test cases, not
  assumed wins. **Design assumption: this is a SECONDARY signal** — most
  users scan and tap, they don't type; nothing in the profile engine may
  depend on hints existing. Tap-captured flag confirmations are the
  primary signal (BUSINESS_PLAN §4 tap-first rule).
- **P1-31** New `src/ask-queue.js` — the ONE interrogation budget, and the
  authority EVERY ask routes through. This is built as a governor first;
  the F4 asks already shipped (diet ask P1-39, category ask P1-40, the
  strictness chain) are RETROFITTED to call it rather than firing on their
  own — until they do, the "one ask per session" rule is not actually
  enforced (they currently fire independently, which is the known debt this
  item closes).
  - Max one interrogation ask per session (session = 24h WhatsApp window).
  - Priority: allergy-tier confirm > generalization/picklist > everything.
  - An ask is only eligible when its answer would change the current
    verdict (BUSINESS_PLAN §4.5). This SUPERSEDES the raw
    discriminator-threshold trigger shipped in P1-40: crossing a threshold
    makes an ask *candidate*, but the queue only fires it if confirming it
    would actually flip THIS scan's verdict (else it waits for a scan where
    it matters). "Fire immediately" (P1-40) means "immediately when the
    budget is free," never "unconditionally."
  - Batched asks count as one. Declines write `declined_asks` with a 60-day
    re-ask cooldown per tag.
  - **Data model (resolves the single-slot vs. parallel-ask fork).**
    `pending_action` stays the ONE validated slot for strictly-sequential
    BLOCKING flows only (city, strictness, delete_confirm — where the next
    message IS the answer). Fire-and-forget asks (P1-32's parallel button
    asks, and any ask that doesn't block the conversation) do NOT use
    `pending_action`; they correlate by the message id we set at send time
    via KV `askmsg:<message_id>` (24h TTL), so a tap/reply resolves by which
    message it answers, not by a single global slot. This is the only way
    two live asks can each await their own independent answer, and it keeps
    `pending.js`'s single-record invariant intact for the blocking flows
    that actually need it.
- **P1-31b** ONE proactive-message budget spanning BOTH interrogation asks
  AND engagement nudges. The ask-queue (P1-31) governs questions; but the
  diet ask (P1-39), category ask (P1-40), Pantry Check invite (P1-55),
  Kitchen Report offer (P1-56), and rotating footer hints (P1-53) are all
  bot-INITIATED messages the user experiences as one stream — "how pushy is
  this bot." Governing them in separate subsystems means each thinks it's
  restrained while their SUM over-messages. Rule: at most ONE proactive
  addition after any given verdict (the interrogation ask OR one engagement
  nudge, never both), and a per-session cap across all proactive types.
  Priority when several are eligible in the same turn: allergy-tier ask >
  any other interrogation ask > engagement nudge. Footer hints (a single
  appended line, not a separate message) are exempt from the message cap but
  still rotate one-at-a-time. The ask-queue owns this budget — it is the one
  place the aggregate is enforced.
- **P1-32** Capture ladder (all responses also honored as typed text — the
  conversational floor):
  - 1 flag → 2-button ask. Button labels are ALWAYS verbs restating the
    action — `[Avoid it always] [It's fine for me]` — never Yes/No, which
    low-attention users answer against the wrong implied question ("yes it
    has gelatin"). No "Just this once" button (cut by decision): not
    answering IS the just-this-once path — silence never writes anything.
  - 2 flags → two parallel fire-and-forget button messages; the user can
    answer BOTH (each message records independently — that is exactly why
    parallel messages beat a single list here); no reply in 24h = soft
    decline (no `declined_asks` write, no cooldown).
  - 3+ flags → Phase 1 fallback: numbered multi-select text ask ("reply
    with numbers, e.g. 1 3"); the mini-Flow replaces this in Phase 2.
  - Allergy-tier flags always get a dedicated solo ask.
- **P1-33 — REMOVED (cut, not deferred).** Reaction-as-input (a 👍
  confirming an ask) is cut entirely. On WhatsApp users 👍 as
  acknowledgement ("ok, thanks"), not semantic confirmation, so inferring a
  restriction from a reaction is a false-positive generator — unacceptable
  for allergy-tier, where a wrong write is a safety write. `reaction` stays
  in `SILENT_DROP_TYPES` permanently (no code change; today's behavior is
  already correct). The `askmsg:<message_id>` correlation mechanism still
  exists — it now serves only real replies/taps (P1-31 data model), not
  reactions. Every confirm therefore comes from an explicit verb-button tap
  or typed text (P1-32), never an ambiguous emoji.
- **P1-34** Confirms write `restricted_ingredients` with provenance
  `{tag, source, confirmed_at, last_reinforced}` per BUSINESS_PLAN §5.
- **P1-35** Free-text declarations/corrections work at any time: "flag
  gelatin for me", "but I eat eggs" → profile edit + (if correcting a
  verdict) corrected verdict re-issued. **This is a real build, not a
  regex**: a dedicated Haiku-backed parser (F8) with its own test suite
  incl. Hinglish and Gujarati transliteration, its own golden set of real
  correction phrasings, and the null-sentinel fallback ("I didn't catch
  that — tap below" + buttons). Design assumption everywhere else is
  tap-first (most users never type); this parser exists so the minority
  path is CORRECT, not so features can depend on it.

**Acceptance:** user asks "is this vegan?" twice on separate days → second
answer's ask slot offers "Set you as Vegan? [Yes/No]" with no picklist.
Scan with 4 lifestyle flags + 1 peanut flag → peanut solo ask this session,
lifestyle batch waits for a later session. Decline gelatin → gelatin ask
does not re-fire within 60 days (unit-test the queue). Two asks never fire
in one session (queue test).

---

### F4 — Profile inference: picklist engine

Simple lookup-table version (BUSINESS_PLAN iteration decision — no scoring
engine in Phase 1; every picklist shown/chosen event is the training data
that decides whether a scoring engine is ever needed).

- **P1-39 Post-first-scan diet ask (the primary profiling path).**
  Immediately after the FIRST successful verdict is delivered (and only
  then — never before value), spend the session's one ask on the diet
  picklist: "Want me to check everything against your diet automatically?
  What do you follow?" — list message rows: Vegetarian · Eggetarian ·
  Vegan · Jain · No onion-garlic · Halal · Swaminarayan · Non-vegetarian ·
  Skip for now. Rules:
  - Highest ask-queue priority; fires once per user, ever.
  - Picking a religious overlay chains its strictness question (existing
    buttons mechanism).
  - **Every pick is a template, not a cage** — the confirmation message
    explicitly teaches customization in the same breath: "Set as Jain
    (Strict). If your family's practice differs — like eating potatoes —
    just tell me and I'll remember." Variance-point asks (P1-46),
    conversational edits (P1-52), and overrides all apply to picked diets
    exactly as to inferred ones; the receipt line shows the deltas.
  - "Skip for now" → the progressive path below, with no proactive re-ask
    (the picklist stays reachable via `menu` → Set my diet; inference
    triggers P1-40+ may still surface a filtered ask later).
  - Rationale (decision record): diet is identity, not a discovered
    preference — one tap after proven value beats six days of inference
    for the base diet. The progressive engine's job narrows to what an
    upfront question can't capture: layered restrictions (allergies,
    lactose, household flags) and per-family nuance.
- **P1-40** Trigger (skippers + layered restrictions): the moment confirmed
  flags cover a category's `discriminators[]` threshold, ask the category
  question **immediately** — same session if the ask budget allows; don't
  wait for extra occasions. Discriminating ingredients exist precisely so
  the engine can commit early (dairy → vegan-vs-vegetarian resolved; root
  veg → Jain-vs-NONG resolved).
- **P1-41** The ask is a list message whose rows come from the cluster→rows
  table (max 4 rows incl. "None — just those ingredients"). Row order =
  discrimination logic (dairy-also-flagged reorders Vegan above
  Vegetarian). **If evidence supports TWO categories simultaneously**, the
  ask presents both plus "Both" plus "Neither" and the user chooses —
  including when one category is already confirmed: the ask then
  re-confirms the first alongside the new candidate ("You're set as
  Vegetarian — looks like Gluten-free might also fit: [Both] [Vegetarian
  only] [Gluten-free only] [Neither]"). Never stack a second category
  silently.
- **P1-42** Explicit category hints skip flag accumulation: a category named
  twice in question phrasing triggers the direct ask.
- **P1-43** Selecting a profile: writes `confirmed_profiles` /
  `base_diet` / `religious_overlay` as appropriate; sends the §4.5
  mode-change announcement (once); retires all pending ingredient asks the
  profile now covers; "None" writes `declined_asks` for every listed tag.
  **Every category pick is immediately followed by the customize offer** —
  the category's variance points as a quick follow-up ("Jain families
  differ on a few things — fine-tune yours? [Fine-tune] [Later]"). Pick →
  customize is one motion; "Later" leaves variance capture to the
  contextual P1-46 asks.
- **P1-44** Choosing Jain/NONG/satvik/swaminarayan/halal from the picklist
  also asks the overlay's strictness question via the existing
  strictness-buttons mechanism where applicable.
- **P1-45** Inferred-but-unconfirmed evidence may ADD caution lines; it may
  never relax, suppress, or auto-verdict. Only confirmed profiles change
  verdict mode.
- **P1-46** Variance-point capture (contextual): when a verdict hinges on a
  variance-point tag for the user's confirmed overlay, the ask slot offers
  the two-button override ask ("contains potato — for you? [Avoid] [Fine]")
  → writes `ingredient_overrides`. Override beats template; survives
  strictness changes; shows in the receipt line
  ("Jain (strict) · your rules: potato ok").

**Acceptance:** confirm wheat flag on two separate days → gluten Yes/No ask
fires; accept → announcement sent, next wheat product is ❌ with receipt
"Gluten-free". Confirm gelatin + milk-solids on separate days → picklist
with Vegan ranked above Vegetarian; choose Vegetarian → dairy products stay
✅, gelatin products ❌. Jain-strict user taps [Fine] on potato → next
potato product ✅ with "your rules: potato ok" in receipt; strictness change
to flexible does not erase the override.

---

### F5 — Commands & discoverability

- **P1-49** Script parity: command keywords (`menu`, `my profile`, cancel,
  help) accept Hindi/Gujarati equivalents (transliterated + native script);
  all asks are button/list-based so replies stay script-independent. Voice
  notes get a dedicated graceful decline ("I can't listen yet — type or
  send a photo 🙏🏾"), not the generic unsupported-media message; voice
  transcription is a Phase 2 candidate, not Phase 3.
- **P1-50** `menu` — list message (≤10 rows, single-select: Scan a label ·
  My profile · Set my diet · Kitchen report · Restaurants ·
  Fasting/pachkhan* · Tithi* · Sunset* · Reminders · Help). *-rows shown
  only to religious-overlay users.
- **P1-51 Profile view.** Trigger phrases (all equivalent, incl.
  Hindi/Gujarati equivalents per P1-49): `my profile`, `my restrictions`,
  `my diet`, `what do you know about me`, `show my settings` — plus the
  "My profile" row in `menu`. Output format (fixed anatomy, like verdicts):

  ```
  Your profile 📋

  Diet: Vegetarian
  Tradition: Jain (Strict)

  From Jain rules: onion, garlic, potato & root veg,
  honey, mushrooms …
  Your own rules:
  • potato — okay for you   (you tapped "It's fine" · 12 Jun)
  • MSG — flagged           (you confirmed on a scan · 3 Jul)

  To change anything, just tell me — e.g. "remove MSG",
  "I eat potatoes", "change my diet". Or reply "reset my
  profile" to start over.
  ```

  Rules: template restrictions and personal deltas are ALWAYS listed
  separately (in a religious context, what the tradition says vs. what the
  user personalized must never blur); every personal entry shows its
  provenance (how + when it was set); the message always ends with edit
  instructions — the view IS the edit surface's front door.
- **P1-52 Edit paths.** Four ways in, all writing the same
  `restricted_ingredients` / `ingredient_overrides` / profile fields:
  1. **Conversational** (works anytime, any phrasing): "remove gluten",
     "stop flagging MSG", "I'm not vegan anymore", "I eat potatoes now",
     "also flag soy", "make me moderate". Each edit → one confirmation
     line restating what changed ("Done — MSG unflagged. ✏️"), never a
     re-print of the whole profile.
  2. **Buttons after the profile view**: the P1-51 message is followed by
     up to 3 quick-edit buttons for the most likely changes
     (`[Change diet]` `[Change strictness]` `[Remove a rule]` — the last
     opens a list message of the user's own current restrictions, tap one
     to remove it). Tap-only path for users who won't type.
  3. **In-flow correction** (P1-35): replying "but I eat eggs" to a
     verdict edits the profile AND re-issues the corrected verdict.
  4. **Fine-tune Flow** (Phase 2) — prefilled variance-point checkboxes;
     not required for Phase 1 because paths 1–3 cover every edit.
- **P1-52b Reset & removal semantics.** `reset my profile` → one
  confirmation button ask, then clears base_diet override, overlay,
  restrictions, overrides, declined_asks (scan history and account remain
  — reset ≠ delete; the existing `delete me` flow is separate and the
  reset confirmation says so). Removing a CONFIRMED profile ("I'm not
  gluten-free anymore") also clears that category's restrictions but
  keeps `declined_asks` history so retired asks don't immediately
  re-fire. Removing an allergy-tier restriction gets one extra explicit
  confirmation (relaxing safety warnings is the one place friction is
  correct — mirrors the override rule in BUSINESS_PLAN §4.5).
- **P1-53** Rotating footer hint (one max) teaches `menu`, `my profile`,
  "why" contextually. New-user welcome shrinks to the §4.5 first-run
  message — now two lines: the scan invitation PLUS the customization
  promise ("As you scan, I learn your diet — and you can customize it
  anytime, down to single ingredients"). Current capabilities-list welcome
  retires for non-Jain entry.
- **P1-56 Kitchen report at 5 scans.** The moment a user's 5th scan
  completes (lifetime count from `scan_history`), offer it in the same
  session: "You've checked 5 products — want your kitchen report?
  [Show me] [No thanks]". Report = scans, flags, top concern, one safe-swap
  suggestion, share hook as the last line. Free (inside the 24h window),
  no template, offered once; afterwards reachable anytime via `menu` →
  Kitchen report. The scheduled WEEKLY digest (template + opt-in) is
  demoted to lower priority — build only if the kitchen report proves the
  format.
- **P1-55 Pantry Check (activation mission).** After the P1-39 diet pick:
  one message inviting a 3-item pantry check (snack · sauce · a trusted
  brand). Footer hints then chain the next specific target after scans 1–2;
  on the third scan, a completion report ("3 checked, 1 flagged" + kitchen
  summary) that also teaches chat-pinning. Guided-discovery tone only — no
  points, streaks, badges, or progress bars, ever (brand rule). Skippable
  and silent-failing: if the user never continues, nothing chases them.
- **P1-54** `acquired_via` stamped at `createUser` (default `organic`;
  campaign/org slugs come from wa.me link keyword when present).

**Acceptance:** `menu` from a no-overlay user shows no tithi/pachkhan rows;
same command from a Jain user shows them. "stop flagging MSG" removes the
restriction and confirms in one message. `my profile` for a Jain user with
overrides shows template and personal rules in separate sections, each
personal rule with provenance and date, followed by quick-edit buttons;
`[Remove a rule]` lists only that user's own restrictions. "remove my
peanut restriction" requires a second explicit confirmation before it
takes effect. `reset my profile` clears profile fields but leaves
scan_history and the account intact. New user's row carries `acquired_via`.

---

### F6 — Journey gating

- **P1-60** `tithi`, `pachkhan`/fasting, `sunset` (navkarsi paths),
  `restaurant` (strictness-aware paths) claim only when
  `religious_overlay` warrants them (jain/swaminarayan/satvik as
  applicable; plain sunset/sunrise time queries remain available to all).
- **P1-61** Existing Jain users (backfilled overlay per P1-03) experience
  zero feature loss — every current journey (incl. the pachkhan/fasting
  menu), reminder, and verdict behavior is preserved. This is a release
  gate, not a nice-to-have.
- **P1-62** classify journeys + `ALLOWED_JOURNEYS` + CLAUDE.md stay in sync
  (add `profile_pick`, `restriction_confirm` needs to `pending.js`).

**Acceptance:** staging regression pass with a backfilled Jain user across:
label scan, food question, fasting menu, tithi, sunset+reminder,
restaurant, delete flow — all unchanged. A fresh vegetarian-default user
asking "pachkhan" gets a graceful "that's part of Jain practice — set Jain
as your tradition?" (an ask-queue item), not a hard feature wall.

---

### F7 — Metrics & analytics

- **P1-70** `events` rows gain: `base_diet`, `overlay`, `verdict`,
  `flagged_tags`, `ask_type`, `ask_outcome`, `acquired_via`, `input_kind`
  (nullable; only populated where relevant).
- **P1-71** Every ask shown/answered/expired is an event (the ask-funnel
  from BUSINESS_PLAN §7 metrics spec).
- **P1-72** Every picklist shown + row chosen is an event (training data for
  a possible Phase-2 scoring engine).
- **P1-73** No raw phone numbers anywhere (existing `hashPhone` rule);
  `scan_history` is keyed by phone (it's user data, not analytics) and dies
  with `deleteUser`.

**Acceptance:** one WAU query and one ask-funnel query, written and
documented in `scripts/` against staging data, return sane results.

---

### F8 — Model routing (Haiku for extraction, Sonnet for judgment)

**Principle:** Haiku handles extraction and classification against a closed
set; Sonnet handles judgment where the answer isn't enumerable. The
watchlist makes this possible: once a tag is known, the verdict is
deterministic code — the model's job shrinks to reading the label, tagging
dictionary misses, and (sometimes) prose. `route-fallback.js` is the
existing proof of the pattern.

- **P1-80** `callClaude` gains a per-call `model` parameter. Model choice is
  declared per call-site, never per user.

| Call site | Model |
|---|---|
| routeFallback re-router | Haiku (already) |
| Image → ingredient-list extraction (OCR-to-JSON) | Haiku |
| Product-front identification (`PRODUCT:` line) | Haiku |
| Unknown-ingredient tagging (dictionary miss → closed tag set) | Haiku |
| Restriction-hint extraction fallback (Hinglish, if regex insufficient) | Haiku |
| Free-text capture parsing (reply → offered options) | Haiku |
| "why" explanations (grounded in provided watchlist rule text) | Haiku |
| Kitchen report generation (P1-56; weekly digest if ever built) | Haiku |
| Verdict on profiled user, all tags known | no model — `renderVerdict()` code |
| Nuanced food/fasting/substitution/medicine questions | Sonnet |
| Branch-B verdict from messy web snippets | Sonnet |
| Complex fasts (beyond menu) | Sonnet |

**Risk analysis & mitigations (binding requirements):**

- **P1-81 Missed allergen via weaker extraction** (the one unacceptable
  failure). The extraction call must return a legibility/confidence signal
  per BUSINESS_PLAN's allergy stance. Low legibility → "resend a clearer
  photo", NEVER a best-effort ingredient list. Allergy-tier tag detection
  runs in code against the dictionary post-extraction, so model choice can
  only affect read quality — and low read quality aborts, it never degrades.
- **P1-82 Confident wrong verdicts on dictionary misses.** A tag assigned
  by Haiku (not the dictionary) may only ever produce ❓/disclosure lines —
  never ✅ or ❌. Every model-assigned tag is logged to the conflict/review
  queue (§6.1); it enters the dictionary only via content-team review.
  - **Exception (2026-09-24, issue #121,
    docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md):** a user may choose, per
    allergy, to have "may contain" / shared-facility lines shown as a ⚠️
    warning instead of a ❌. Only by an explicit tap or a clear typed choice;
    the default is ❌. Ingredients actually in the recipe are always ❌. The
    choice and when it was made are stored per rule in
    `users.rule_advisory_warn`. A model-guessed may-contain line for a
    warn-only allergy still shows a "might say" ⚠️ line — it never goes silent.
- **P1-83 Silent quality drift / no ground truth.** Before any site swaps
  to Haiku: a golden set of ≥50 real label photos (incl. blurry, Hinglish
  packaging, Indian sweets boxes) with hand-verified ingredient lists lives
  in the repo; extraction accuracy is measured per model. Swap gate:
  Haiku ≥ Sonnet−2% exact-tag recall on the golden set, and 100% parity on
  allergy-tier tags. Re-run on every model version bump.
- **P1-84 Latency regression on the two-call path** (Haiku extract →
  Sonnet prose when ambiguity remains). Accepted for the minority path;
  guard: the code-render path (no second call) must cover ≥70% of
  profiled-user scans on staging, else the split is renegotiated.
- **P1-85 Tone/anatomy divergence between code-rendered and
  Sonnet-rendered verdicts.** `renderVerdict()` owns the §4.5 anatomy for
  BOTH paths — Sonnet output is slotted into the template (explanation
  body only), never free-form.
- **P1-86 Multilingual quality.** Gujarati/Hindi/complex Hinglish replies
  route to Sonnet until the golden set proves Haiku parity per language;
  the language-detection signal already exists (`users.language`).
- **P1-87 Failure discipline.** Every Haiku site inherits the null-sentinel
  rule unchanged: null → defined fallback (Sonnet retry, re-ask, or
  CLAUDE_UNAVAILABLE) — never a degraded guess.
- **P1-88 Rollout sequencing.** Swap order: (1) product-front
  identification, (2) OCR extraction, (3) unknown-ingredient tagging,
  (4) hint/reply parsing — each gated on golden-set eval + one week of
  staging conflict-log review. Never swap more than one site per deploy.
  **Prerequisites (both from §6 open questions):** the golden set must
  exist (open q#5 — critical path) and the UPC fast-path (P1-29f) must be
  measured first, since if barcode lookup covers a large share of packaged
  scans, OCR extraction — the token sink, and the reason to reconsider
  whether it should lead the swap order over identification — carries fewer
  tokens than assumed and F8's ROI shrinks accordingly. Re-baseline F8's
  expected savings against post-P1-29f traffic before starting.

**Expected effect:** ~50–65% Claude spend reduction at the 1,000-MAU cost
model (70–80% of tokens are extraction + routine verdicts), faster image
scans, and a higher effective daily spend-cap ceiling. Cost is the reason;
the gates above are the price of it.

**Acceptance:** golden-set eval script in `scripts/` runs against both
models and prints per-tag recall incl. allergy-tier parity; a
dictionary-miss tag renders as ❓ (unit test); `callClaude` model param
defaults to current behavior so unswapped sites are byte-identical.

---

## 4. Phase 1 rollout

1. F0 refactors land first as their own PRs (behavior-frozen, tests green).
2. Migrations run in BOTH Supabase SQL editors (staging first).
3. Features F1→F7 behind a `PIVOT_MODE` env var on staging; the staging
   WhatsApp number runs pivot mode for ≥1 week of live self-testing
   (there is no local dev server — live staging IS the test environment).
4. Jain regression gate (P1-61) signed off manually before prod deploy.
5. Prod deploy from `main` only; `isitjain.us` link/brand generalization is
   a separate marketing-track item, not blocking.

---

## 5. Success criteria (90 days post-launch)

| Metric | Target |
|---|---|
| Weekly returning scanners | growing week-over-week; baseline set in month 1 |
| First-scan → second-scan conversion | ≥ 40% |
| Activation: 3 scans across ≥2 distinct days in week one (hypothesis — validate threshold from scan_history retention curves) | baseline month 1, then target set from data |
| Pantry Check completion (3-item starter mission) | ≥ 25% of diet-setters |
| Soft-ask accept rate | ≥ 50% (below → asks fire too early) |
| Picklist accept rate (any row except None/Skip) | ≥ 70% |
| Post-first-scan diet ask: skip rate | < 30% (higher → question timing/copy wrong) |
| Time-to-confirmed-profile, median | ≤ 1 day (pickers are the majority path; skippers converge via inference within ~14 days) |
| Jain-user retention through migration | no measurable drop |
| ❓ verdict rate | < 15% of scans (higher → watchlist gaps; check per-category) |

---

## 6. Open questions (decide before the relevant build starts)

1. **Claude tagging vs. dictionary conflicts** — when Claude tags an
   ingredient the dictionary knows differently, dictionary wins; but log the
   conflict. Who reviews that log, how often? (Content-team process, not
   code.)
2. **`PIVOT_MODE` sunset** — flag removed after prod stabilizes, or kept as
   a kill switch through Phase 2?
3. **OpenFoodFacts barcode lookup** — DECIDED: pulled into Phase 1 as a
   cost/latency fast-path (P1-29f), not deferred. It's the single biggest
   spend lever in the scan path (skips the vision call for known products)
   and it gates F8's ROI, so it's built/measured early rather than reactively
   "if complaints appear."
4. **wa.me keyword scheme for `acquired_via`** — finalize slug format with
   the first org partner before printing any QR posters.
5. **Golden-set sourcing (P1-83) — CRITICAL PATH, unblock now.** The golden
   set is the gate on F8, which is the biggest cost win (~50-65% spend cut),
   so its sourcing is no longer a "decide later" item — it blocks the whole
   F8 track and must be resolved before F8 starts. Decision needed: (a) a
   CONSENTED opt-in image-retention path built specifically for eval (the
   default no-retention posture stays for everyone else), and/or (b)
   public/synthetic Indian-market label images to seed the set. Assign an
   owner to photograph/verify the ≥50 labels (incl. blurry, Hinglish
   packaging, sweets boxes). Until this exists, F8 cannot start regardless of
   engineering availability.
6. **Prompt-cache TTL revisit** — the static-block cache runs a 5-min
   ephemeral TTL today (not 1h) on the premise that traffic is "bursty."
   Pantry Check (P1-55) and Kitchen Report (P1-56) are explicitly designed to
   create MULTI-SCAN sessions (3-item check, 5th scan in one session), which
   converts bursty traffic into dense sessions and likely flips the 1h TTL
   back to favorable. Re-measure the cache economics AFTER P1-55/56 ship;
   the current 5-min choice is an assumption those features are built to
   invalidate, not a settled decision. (If raised to 1h, also bump the
   cache_creation multiplier in `claude.js` per its existing note.)

---

## 7. Out of scope for Phase 1 (explicit)

Out of scope for Phase 1 (deferred): WhatsApp Flows (all of them —
customize, fine-tune, 3+-flag mini-Flow); profile sharing / delegates;
weekly digest (lower priority — kitchen report P1-56 covers the format);
clean-label watchlist (MSG etc. — the *stance* is decided, the category
ships Phase 2); skincare repositioning; safe-products list; household
profiles; menu-photo scanning; annotated image verdicts; voice notes;
group-chat presence; monetization; India-market entry; halal distribution
push (category built Phase 1, marketed Phase 2).

Removed entirely (decisions, not deferrals): vrat mode; WhatsApp Channel
(revisit post-launch). Pachkhan/fasting menu is kept, gated to
religious-overlay users.

## 8. Phase 2–3 pointers (specs to be written when scheduled)

- **Phase 2:** mini-Flow for 3+ flags and fine-tune variance Flow (both
  `flow_action_payload`-prefilled, no data-exchange endpoint); customize
  Flow; profile sharing (`profile_links`, two-sided consent, delegates
  read-only, "for <name>" sticky switch); clean-label + skincare
  categories; halal distribution push; safe list; barcode community
  cache; migration 007 column drops (community, strictness, observance);
  temple/parent-group distribution kits; weekly digest ONLY if the
  kitchen report proves the format (lower priority).
- **Phase 3:** household profiles ("checking for Priya" — reuses delegate
  active-profile resolution); menu-photo scanning; annotated image verdict
  cards; voice-note transcription; Hinglish/Gujarati response polish as a
  marketed feature; revisit WhatsApp Channel.
