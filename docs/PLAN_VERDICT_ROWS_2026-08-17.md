# Plan — the labelled verdict rows (`*Worth knowing*`)

**Status:** approved in outline, not built. Written 2026-08-17.
**Supersedes parts of:** `PRD-verdict-message.md` §3.1–3.5, §6.
**Read first:** `docs/INGREDIENT_ENGINE_SPEC.md` (the two-axis rule), and
`verdict.js`'s own header comments — several of them record decisions this plan
reverses on purpose.

---

## 1. What changes, in one line

The verdict's three prose lines become four **labelled rows** under a shared
`*Worth knowing*` header, and the additive footnote — which currently has to
fight the nutrition line for a single slot — gets its own row.

**The wording inside every line is unchanged.** This is a layout and labelling
change, not a copy rewrite. That is the whole reason it is small.

---

## 2. The two shapes

### Verdict mode

```
*Britannia Good Day*
*❌ Better skip this*
▶︎ _Why_: Contains egg, and more.

*Worth knowing*
💡 _Wellness_: over half of this is sugar.
🧾 _Also in here_: color additives — Red 40 and Tartrazine.
🚩 _Allergy_: has gluten and soy. Want me to remember that?
```

### Cold start (no profile)

No Why row — there are no rules yet to explain, and the veg statement *is* the
call. This is `§3.9.2`'s "cold start is not a verdict" holding.

```
*Maggi 2-Minute Masala Noodles*
Vegetarian.

*Worth knowing*
🍽 _Tradition_: <see §9 open item 1>
💡 _Wellness_: one serving of this has about 20% of a day's sodium.
🧾 _Also in here_: Refined Palm Oil — high in saturated fat.
🚩 _Allergy_: contains gluten and soy.
```

---

## 3. The rows, and where each gets its data

| Row | Source field | Set by | Notes |
|---|---|---|---|
| `▶︎ _Why_` | `violations` / `uncertain` | `verdict-eval.js:400`, `:429` | Verdict mode only. Never on ✅ — deliberate, see §7. |
| `🍽 _Tradition_` | `notable`, category `onion_garlic_potato` | `verdict-eval.js:263` | Cold start only. |
| `💡 _Wellness_` | `btw` | `pickBtwFact`, wired in `rebuild-food.js:1588` | Nutrition ONLY now — see §5. |
| `🧾 _Also in here_` | `footnotes` | `collectFootnotes`, `verdict-eval.js:174` | New row. 54 tags, 7 groups. |
| `🚩 _Allergy_` | `allergens` (verdict) / `notable` (cold start) | `verdict-eval.js:398` / `:263` | Carries the ask's question. |

The header prints only if at least one row fired. Zero rows → name and call
only.

### Row order is fixed: Tradition → Wellness → Also in here → Allergy

Allergy is **last** so the question it carries (`Want me to remember that?`)
sits directly above the buttons that answer it. Adjacency to the mechanism beats
abstract severity ranking.

This also happens to be the order the code already has (`btw` at
`verdict.js:1193`, `Heads up` at `:1289`), so verdict mode needs no reordering.

**Known wart:** `next-ask.js` picks one ask per message and it is not always
about allergens — cold start's is often `tradition_pick`. When that is the
riding ask, the row next to the button is the wrong one. Shipping fixed order
anyway; revisit on staging. There is precedent for reconciling a row with its
ask (`askEnumerates`, `combineAskWithHeadsUp`) if it turns out to matter.

---

## 4. Cold start joins the same shape

`notable` is not, as first assumed, "a list of everything interesting". Its
whole universe is `NOTABLE_LABEL` (`verdict-eval.js:64`):

```
Gluten · Peanut · Tree nut · Sesame · Soy · Shellfish · Egg · Dairy
· Onion/Garlic/Potato
```

That is **exactly** verdict mode's `HEADS_UP_ALLERGEN_LABEL`
(`verdict.js:239`), plus one non-allergen category. So cold start already has
the Allergy row's data; it was just rendering it as unlabelled prose.

Two consequences:

1. **Reuse `HEADS_UP_ALLERGEN_LABEL`** for cold start's Allergy row rather than
   exporting `NOTABLE_LABEL` into `verdict.js`. Both modes then say identical
   words by construction, and there is no new import (and no import cycle to
   reason about).
2. **`onion_garlic_potato` is not an allergen.** It is a tradition concern
   (Jain/BAPS). It gets pulled out into its own Tradition row — filing it under
   "Allergy" would be wrong, and dropping it would lose the Jain signal at
   exactly the moment we do not yet know the user is Jain.

### This fixes a live bug for free

Cold start prints the **ingredient name** —
`v.notable.map((n) => shortNotableName(n.name))` at `verdict.js:1011` → "Also
has wheat flour, sugar, milk solids."

Verdict mode prints the **category**, because of a real user report on
2026-08-12: *"i dont know what chocolate chips means and why its bad for me."*
Nobody scanning for a soy allergy asks whether it has chocolate chips.

Cold start never got that fix. Each `notable` entry already carries `category`,
so the switch is free.

---

## 5. Splitting the footnote out of the Wellness slot

Today the nutrition line and the additive footnote share ONE slot, and
nutrition always wins:

- `verdict.js:825` — `asideLine()` returns `v.btw || footnoteAside(v.footnotes)`
- `verdict.js:1189` — the footnote renders only when the verdict is ✅ **and**
  there is no nutrition line

So a product with high sugar *and* Red 40 shows only the sugar, and on a ❌/❓
the footnote never appears at all.

**After this change the Wellness row is `v.btw` only**, and footnotes get their
own row. `asideLine` survives purely as a predicate (see §6).

### Why the merge is safe to undo

`verdict.js:154` gives the reason the footnote was folded into one slot: "one
slot means it can never stack with the sugar line into a panel." The line it
replaced was literally named **`🧾 Worth knowing: Red 40`**, cut for being "a
fifth glyph and a permanent extra row for trivia."

The new header is named `*Worth knowing*`. It gives that tier back the exact
home it lost, and the panel objection does not apply to rows that are
deliberately grouped and labelled as secondary.

### Reversal: footnotes now fire on every state

They are ✅-only today, on purpose — on a ❌ they "read as noise after the user
has already been told to put it down."

**Reversed, decided explicitly.** Same reasoning already applied twice: the
nutrition Btw was extended to ❌ on 2026-08-14, and to ❓ on 2026-08-16, both on
the grounds that category-teaching information is worth carrying regardless of
the call. A labelled row inside a block marked secondary is a much weaker noise
risk than a bare fifth line was.

Expect this to be the **most-shown row of the four** — colours and preservatives
are on most of the aisle. The dictionary is already pruned for exactly this
(citric acid, vitamin C and the common gums were deliberately left out —
`watchlist.js:820`). If it reads as wallpaper on staging, the revert is a
one-line gate.

### What is in the tier — 54 tags

| Group | n | Contents |
|---|---|---|
| Colours | 10 | Red 40, Yellow 5/6, Blue 1/2, Green 3, Red 3, caramel colour, titanium dioxide, paprika extract |
| Seed oils | 5 | sunflower, canola, corn, cottonseed, safflower |
| Preservatives | 4 | sodium benzoate, potassium sorbate, calcium propionate, sodium nitrite |
| Sweeteners | 2 | artificial sweetener, stevia |
| Flavour enhancer | 1 | MSG |
| Antioxidant | 1 | BHA/BHT |
| *(ungrouped, render under their own name)* | 31 | palm oil, vanaspati, interesterified fat, TBHQ, potassium bromate, propyl gallate, PGPR, SSL, polysorbates, CMC, carrageenan, natural gums, maltodextrin, modified/corn starch, phosphoric acid, hexane solvent, alcohol, live cultures, olive/coconut/avocado oil, chia, flaxseed, whole grains, black salt, chaat masala, papad, puffed rice, traditional sugar, pseudo-fibre filler |

Note the last dozen are **positive** (chia, flaxseed, olive oil, live cultures,
whole grains). The tier forbids any judgement, so this row can be good news.
That is why the label stays neutral — "Also in here", never anything implying
caution.

---

## 6. `swapWorthyAside` must not move

`swapWorthyAside` (`verdict.js:839`) gates the swap button and carries a
documented near-miss bug: once a ✅ could hold a *positive* Btw line, using
`!!asideLine(v)` as a proxy for "there's a real reason to swap" inverted.
`rebuild-food.js:1805` reads `asideLine` the same way, for `hasExplain`.

**Therefore `footnoteAside` keeps its current return string unchanged** — both
callers only test it for truthiness, and changing what they test would smuggle
a behaviour change inside a copy change. That is how the swap bug got in the
first time.

The `"this has "` prefix is stripped in a new thin `footnoteRow()` at the single
place the string is now rendered ("Also in here: this has color additives" says
"has" twice; the label already does that job). Pin `swapButtonApplies` with a
test before and after.

---

## 7. Edge cases

| Case | Result | Fine? |
|---|---|---|
| ✅ safe | No Why row, by design (`verdict.js:1049`) | Keep one blank line before the header regardless, or ✅ loses its breathing room along with the one being removed |
| ❌ with empty `violations` | Cannot happen — `violations` is built inside `if (hardHits.length)` (`verdict-eval.js:400`) and nothing outside `verdict-eval.js` constructs a `not_safe`. The guard at `:1125` is defensive only | ✓ |
| No serving-size data (~39% of products) | No Wellness row | ✓ |
| `askEnumerates` true | Allergy row suppressed — the picker lists a superset | ✓ |
| All rows empty | Name + call only, no header | ✓ |
| Advisory allergen ("may contain peanuts") | Already split into `advisory`/`direct` buckets at `:1225`; must survive. `Contains may contain peanuts` is the bug that split exists to prevent | Preserve |
| Long / all-caps OFF titles | `displayName` caps at `NAME_CAP` already | ✓ |
| Product name containing `*` `_` `~` | Would break the bolding for the rest of the line | Strip in `displayName` |
| `📷 I couldn't read the label` | No rows | ✓ |
| Prepared food | Separate renderer (`verdict.js:1731`), gets none of this | Accepted divergence, see §8 |

---

## 8. Deliberately NOT changing

- **`receiptLine`** (`verdict.js:111`, live at `:1751`). It is the only thing
  telling a prepared-food user which rules were applied, on a path that is ❓ by
  construction. Stays.
- **`renderCheckedAs`** (`verdict.js:566`) is dead — zero call sites — but
  sweeping it is unrelated to this change.
- **Explain more's `*Why*` header** (`verdict.js:1379`). `whyLine` (`:1459`)
  builds nearly the same sentence as the new Why row, so tapping Explain more
  re-answers a question just answered — nominally against `§7.4` ("not a second
  verdict"). Accepted as-is.
- **Caps and tail wording.** Per the 2026-08-17 call, existing behaviour is
  kept: Why shows 2 + `"and more"`, Allergy shows 3 + `", and N more"`, the
  footnote shows 2 + `"and N more"`. This leaves **three different tail
  phrasings in one message**; unifying them is a one-line change if wanted.
- **The prepared-food renderer**, which has no name line and no rows.
- **The two-axis rule.** Nothing here lets a panel fact reach the verdict. Every
  row is display-only; no row changes ❌/❓/✅.

---

## 9. Bug fixes folded in

Both exist today and almost never render, because footnotes are ✅-only *and*
lose the slot to nutrition. Giving them a row exposes both.

1. **Palm oil loses to MSG.** Only one group is ever named, ranked by
   `FOOTNOTE_ASIDE_ORDER` (`verdict.js:225`). MAGGI carries palm oil, MSG and
   guar gum, so the line reads "this has a flavor enhancer — Flavour Enhancer
   (INS 621)" and never mentions the palm oil. That list's own comment calls
   palm oil "the single additive this audience asks about most" — it just sat
   below two groups that outranked it. **Fix:** move `__solo:palm_oil` to
   second, behind colours.
2. **Flavour-enhancer stutter.** `sameWord` exists to drop a name that merely
   repeats its group word, but Indian labels print "Flavour Enhancer (INS 621)"
   and `shortNotableName` deliberately keeps a short bracket, so the strings
   never matched. **Fix:** strip bracketed content inside `sameWord`'s
   normaliser. Note the guard *drops* the entry, so a product whose only
   footnote is a flavour enhancer now renders no row — consistent with what the
   guard already does for colours.

---

## 10. File-by-file

| File | Change |
|---|---|
| `src/verdict.js` | Row prefixes + header; bold name and call; drop the blank before Why; split the footnote into its own row; `footnoteRow()`; delete `namedIngredientAbove` and the "also has" wording; cold-start rows; `displayName` strips `* _ ~`; `FOOTNOTE_ASIDE_ORDER` reorder; `sameWord` bracket strip |
| `src/rule-add.js` | `buildFormOfferBody` (`:234`, `:241`) — its duplicate `Heads up:` becomes the 🚩 form |
| `tests/` | ~25 exact-string assertions across `verdict`, `footnotes`, `nutrition-claims`, `rule-add`, `rebuild-food`, `panel-render`. `verdict.test.js:247` asserts `not.toContain('Worth knowing')` and now flips meaning |
| `PRD-verdict-message.md` | §3.1–3.5, §6 |
| `MEMORY.md` | The reversal in §5 and the two fixes in §9 |

### Not needed

- **No cache bump.** `verdict-cache.js` stores the `evald` object, and `btw` is
  computed *outside* the cache (`rebuild-food.js:1588`), so no stale entry can
  serve old wording.
- **No Meta template resubmission.** The approved templates carry no verdict
  text at all (`scan-action-templates.js` header). The verdict stays a plain
  free-form message.

---

## 11. Open items

1. **Tradition row copy — unresolved, needs a call.** `buildFormOfferBody`
   already owns a tradition clause ("onion and garlic that some traditions
   avoid", `rule-add.js:237`), but it hardcodes onion/garlic while the
   cold-start group is onion/garlic/**potato**, and `notable` keeps only ONE
   ingredient per category — so we know *that* something in the group matched,
   not which of the three. Options:
   - name the matched ingredient we actually have: `🍽 _Tradition_: has Onion
     Powder — some traditions avoid this.` (accurate, invents nothing)
   - reuse rule-add's fixed clause and accept it may not name what matched
   - widen `collectNotable` to keep every hit in the group, then name them all
     (a `verdict-eval.js` change, larger)
2. **`DISCLOSURE_ORDER`** (`verdict.js:85`) sequences only 5 of the 9 notable
   categories — tree nut, sesame, soy and shellfish sort last, stably. Worth
   filling in, not strictly part of this.
3. **The 200-character body ceiling** in `PRD §3.5` was never implemented (no
   length check exists in the renderer). The header plus four labels adds ~55
   characters of chrome to every message, so this matters more than before.
4. **Fixed row order vs. ask-adjacency** (§3) — decide after staging.

---

## 12. Verification

No local dev server; live behaviour is staging only.

1. `npx vitest run` — full suite, more than once (a genuinely flaky test was
   found on 2026-07-27 only by running three times).
2. `npx wrangler deploy --env staging`, then message the WhatsApp number with
   real packets covering: a ❌ with all four rows; a ✅ with only Wellness; a
   cold-start scan; MAGGI (the palm-oil ranking fix); something with "Flavour
   Enhancer (INS 621)" (the stutter fix); a product with an advisory
   ("may contain") allergen; a prepared-food query (should be unchanged).
3. Check the swap button still appears and disappears on the same products as
   before — §6 is the one place this can break invisibly.
