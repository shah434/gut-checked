// ============================================
// next-ask.js — which profiling ask (if any) fires on this scan, and
// everything needed to send it. ONE pure function replacing a ~90-line
// if-else precedence chain that sat inline in the middle of rebuild-food.js's
// hot path.
//
// Why it had to come out of there (recommendation-engine review, 2026-07-27):
//
//  1. The precedence and mutual exclusion between the asks — which is where
//     the duplicate-ask bug lived for a month — existed only as statement
//     ORDER in an async function with `await sendButtons` between the
//     branches. No test could reach it. The individual predicates
//     (findTriggeredCategory, findVariancePointToAsk) were pure and well
//     tested; the thing that actually decided what a user saw was not.
//  2. Living inside ONE scan branch is what produced the coverage gaps:
//     prepared-food and legacy-Jain scans got no category or variance ask at
//     all. maybeSendFirstScanDietAsk was extracted for exactly this reason
//     when the same bug hit the diet ask; this is the rest of that job.
//  3. Merging an ask onto the verdict's own message (one notification, not
//     two) requires knowing WHICH ask won and HOW to render it *before* the
//     verdict is rendered. That's this descriptor.
//
// PURE — no I/O, no env, no sending, and the clock is injected. The caller
// sends, persists and logs. `serializePending` is pure (pending.js), so the
// pending record is built here too: an ask that cannot be serialized must
// not be offered at all, and that decision belongs with the decision.
//
// PRECEDENCE: cold-start offer > diet > variance > add loop > category,
// never two in one turn.
//
// The diet ask used to outrank everything, on the argument that without a
// diet every verdict is a disclosure rather than an answer. Still true — but
// the contextual add offer satisfies that premise too: flagging one
// ingredient flips hasProfile (effectiveRestrictions), so scan 2 is a real
// verdict either way. Given both routes work, ask the better question
// (2026-08-12, PRD-verdict-message.md §3.9). The picklist keeps its own key
// and clock, so it still gets its turn on a scan with nothing to ask about.
// ============================================

import { serializePending } from './pending.js';
import { DIET_PICKLIST } from './onboarding.js';
import { CATEGORIES } from './watchlist.js';
import { findTriggeredCategory, buildCategoryAsk, appearancesForCategory, CATEGORY_YES } from './category-ask.js';
import { ALLERGY_PRIORITY } from './ask-queue.js';
import {
  scanSuggestsTradition, traditionAskEligible, buildTraditionAsk, TRADITION_ASK_KEY,
} from './tradition-ask.js';
import { findVariancePointToAsk, buildVarianceAsk } from './variance-ask.js';
import { offerableFromScan, buildAddOffer, ADD_ASK_KEY } from './rule-add.js';
import { canAsk, dietClock, DIET_ASK_KEY } from './ask-ledger.js';
import { hasConfirmedDiet } from './profiles.js';
import { settledCategories, allergyRowNames } from './allergen-relevance.js';

// The ADD loop's backoff clock is the ledger's own scan counter, not an
// appearance count: the question isn't about one ingredient, so "how many
// times has peanut come up" is the wrong measure. "How many scans have you
// done since I last asked" is the right one.
function ledgerScans(ledger) {
  return Number(ledger?.scans) || 0;
}

// The rows/afterword a text fallback appends under an interactive ask's
// body. Derived from DIET_PICKLIST's OWN fallbackText rather than rebuilt
// from its rows: the picker's ids are deliberately gappy (1,2,3,4,6,8 —
// halal and non-veg are no longer offered but keep their ids so a stale
// 24h pending still resolves to the diet the user tapped), and a fallback
// that renumbers them reads as a bug. The merged diet-ask path had been
// re-deriving numbered rows here, quietly reintroducing exactly the gappy
// list that was removed on purpose.
const DIET_FALLBACK_SUFFIX = DIET_PICKLIST.fallbackText.startsWith(DIET_PICKLIST.body)
  ? DIET_PICKLIST.fallbackText.slice(DIET_PICKLIST.body.length)
  : `\n\n${DIET_PICKLIST.rows.map((r) => r.title).join(' · ')}`;

function categoryFallbackSuffix(ask) {
  return `\n\n${ask.rows.map((r) => `• ${r.title}`).join('\n')}`;
}

// Decide the one ask for this turn.
//
//   user      the user row (pre-update)
//   profile   effectiveRestrictions(user) — passed in, not recomputed
//   evald     evaluateVerdict output for THIS scan
//   flagHits  the UPDATED per-tag counts (post-incrementFlagHits), so the
//             ask is judged against this scan's evidence, not the last one's
//   currentScanTags  the tags THIS scan flagged — what keeps a category ask
//             contextually relevant to the label in the user's hand
//   taggedIngredients  the full tagged list, for the ADD loop's offer (it
//             needs the ingredients themselves, not just their tag ids)
//   ledger    ask-ledger.js state, already legacy-folded
//   intent    stored on the pending so the reply can resume the journey
//   now       injected clock (Date) — keeps this testable
//
// Returns null, or a descriptor:
//
//   kind          'diet_pick' | 'variance_pick' | 'category_pick'
//   key           the ask-ledger key to record against
//   appearances   the ledger's backoff clock reading at send time
//   coversTags    tags this ask is ABOUT — renderVerdict suppresses its own
//                 typed "flag X" CTA for these, so the same question is
//                 never posed twice in two modalities in one turn
//   body          the ask's own text (the caller concatenates it onto the
//                 verdict, or sends it alone if the merge would be too long)
//   buttons       reply buttons, or null when this ask is a list
//   rows/buttonLabel/fallbackSuffix   the list rendering
//   pending       serialized pending_action record
//   fields        extra user fields to persist alongside the pending
export function nextAsk({ user, profile, evald, flagHits, currentScanTags, taggedIngredients, ledger, intent, now = new Date() }) {
  const isDisclosure = evald?.mode === 'disclosure';

  // 1. Diet pick — now on the ledger under ONE key (2026-07-28), where every
  // other ask already lives.
  //
  // It used to be gated on the `diet_ask_sent_at` timestamp, on the reasoning
  // that it is not evidence-driven and has no appearance clock. True, but the
  // consequence was that a single IGNORED picklist — sent on someone's
  // second-ever message, before the product had shown them anything — ended
  // the most valuable question in the app permanently. Silence is weak
  // evidence; this module was written specifically to stop treating it as a
  // final answer, and the diet ask was the one question still opted out.
  //
  // The clock is total scans (ledgerScans), same as the add loop: the diet
  // question has no subject tag to count appearances of, and "how much of
  // this product have you now seen" is the thing that actually changes
  // whether someone will invest thirty seconds. BACKOFF_APPEARANCES [0,3,8]
  // then gives scan 1 → ~scan 4 → ~scan 12 → retired, with the global
  // cooldown and the two-soft-nos budget applying as they do everywhere else.
  //
  // `diet_ask_sent_at` is still WRITTEN below (dual-write, same posture as
  // declined_asks): it is what loadLedger seeds legacy users from, and a
  // rollback must not re-ask everyone.
  // COLD START (PRD-verdict-message.md §3.9): before the abstract picker
  // fires, check whether the packet in their hand can ask a better question.
  //
  // The diet picklist asks "what do you follow?" — abstract, open-ended, and
  // it reads as homework at the exact moment the user has been given nothing
  // yet. The add offer asks about ingredients we just found in the product
  // they are holding: concrete, one tap, and it comes with the answer to their
  // actual question already delivered above it.
  //
  // Same machinery either way. This is a precedence change, not a new ask —
  // the loop below already builds the list from the scan, keys the ledger
  // correctly, and is dismissible in one tap.
  //
  // Only when the scan HAS something to ask about. A clean label (nothing
  // flaggable, or one thing, which the category ask handles better) falls
  // through to the picklist, which is still the right question when the
  // product gives us nothing to work with.
  //
  // The picklist is not retired: it keeps its own ledger key and clock, so a
  // user who never answers a contextual ask still meets it on a later scan.
  // offerableFromScan, not flaggableFromScan (2026-08-21) — BOTH call sites
  // must use the gated list or the two disagree and a real bug appears: this
  // one decides whether the scan "wins" over the diet picklist, so an
  // ungated 2-tag tradition set would suppress the diet question here and
  // then find nothing to offer below, leaving the turn with NO ask at all.
  const coldStartFlaggable = isDisclosure ? offerableFromScan(user, taggedIngredients) : [];
  const coldStartWins = coldStartFlaggable.length >= 2
    && canAsk(ledger, ADD_ASK_KEY, ledgerScans(ledger));

  if (isDisclosure && !coldStartWins && canAsk(ledger, DIET_ASK_KEY, dietClock(ledger))) {
    const pending = serializePending({ need: 'diet_pick', intent });
    if (pending) {
      return {
        // key/appearances MUST match what canAsk read above — the caller
        // feeds them straight to recordShown, and a mismatch would store the
        // send under a key the gate never checks, re-firing every scan.
        kind: 'diet_pick', key: DIET_ASK_KEY, appearances: dietClock(ledger), coversTags: [],
        body: DIET_PICKLIST.body,
        buttons: null,
        rows: DIET_PICKLIST.rows,
        buttonLabel: DIET_PICKLIST.buttonLabel,
        fallbackSuffix: DIET_FALLBACK_SUFFIX,
        pending,
        fields: { diet_ask_sent_at: now.toISOString() },
      };
    }
    // An unserializable pending must never block the verdict, and must not
    // silently fall through to a DIFFERENT ask either — the user is still
    // dietless, and a category ask is the wrong question for them.
    return null;
  }

  const userWithHits = { ...user, flag_hits: flagHits };

  // 2. Variance point — Jain/BAPS only. The outer overlay check is a cheap
  // early-out; findVariancePointToAsk resolves the user's own overlay
  // internally (honey is also a vegan discriminator, which is why tag
  // membership alone is not enough).
  const hasOverlay = (profile?.restrictions || []).some((r) => r.category === 'jain' || r.category === 'baps');
  if (hasOverlay) {
    const tag = findVariancePointToAsk(evald, userWithHits, ledger);
    if (tag) {
      const pending = serializePending({ need: 'variance_pick', intent, tag });
      if (pending) {
        const ask = buildVarianceAsk(tag);
        return {
          kind: 'variance_pick', key: tag,
          appearances: Number(flagHits?.[tag]) || 0,
          coversTags: [tag],
          body: ask.body,
          // Only "It's fine for me" renders as a button (2026-08-14) — this
          // ask rides the verdict message, which may also carry Explain
          // more/Swap, and WhatsApp caps a message at 3 buttons total.
          // "Avoid it always" stays fully answerable typed ("avoid", "no",
          // "keep flagging it") — pending-registry.js's resolveVariancePick
          // rebuilds the FULL 2-option set fresh from buildVarianceAsk(tag)
          // for interpretation, independent of what actually rendered here,
          // so nothing about resolving that reply changes.
          buttons: ask.buttons.filter((b) => b.id === 'fine'),
          rows: null, buttonLabel: null, fallbackSuffix: '',
          pending, fields: {},
        };
      }
    }
  }

  // Shared by the two category passes below — allergy-tier above the
  // tradition ask, lifestyle below it.
  const categoryDescriptor = (catId) => {
    const ask = buildCategoryAsk(catId);
    const coversTags = CATEGORIES[catId]?.discriminators || [];
    // True when this category's own tags are among the allergens the
    // verdict's "Heads up:" line is naming this same turn — the case where
    // verdict.js folds this ask's question into that line instead of
    // sending it as its own sentence (2026-08-12). Decided once, here, and
    // threaded through both the render (renderVerdict's
    // combineAskWithHeadsUp) and the pending record (so a later free-text
    // reply is interpreted against the question actually shown, not the
    // standalone wording buildCategoryAsk reconstructs — pending-registry.js).
    // Folded only when the Allergy row will really NAME one of this ask's
    // tags (allergyRowNames — the same predicate verdict.js prints with), not
    // merely when such an allergen exists. If the row is hidden for it, the ask
    // rides with its own sentence instead of a bare button.
    const settled = settledCategories(user);
    const folded = (evald?.allergens || []).some((a) => coversTags.includes(a.tag) && allergyRowNames(a, settled));

    // A FOLDED ask has no sentence of its own — its question lives inside
    // verdict.js's 🚩 Allergy row. That row leaves the question out on a ❌
    // (bad timing: they're putting the packet back), and leaves the whole
    // category out once the user has answered it (settledAllergenCats). In
    // either case the ask's buttons used to ride anyway: live on prod
    // 2026-09-24, "Contains: milk, soy" for a soy-allergic user came back
    // "❌ Better skip this / Why: Has soy" with a bare "Yes, let's pick"
    // button answering a question that was never asked. If the row won't
    // carry the question, this ask doesn't ride — the next candidate does,
    // and the category is simply asked on a later scan.
    // A category the user already ANSWERED is never asked again, folded or
    // not; a folded ask on a ❌ is withheld (the row omits the question there).
    if (settled.has(catId) || (folded && evald?.verdict === 'not_safe')) return null;

    // 3+ rows (vegetarian/vegan/eggless/dairy_free) — buildCategoryAsk's own
    // `buttons` is null here (WhatsApp's list message can't carry buttons
    // alongside it, so there's no free slot for Explain more the way the
    // 2-row categories get one). Reworked 2026-08-19, same shape as
    // tradition_pick: a "Yes, let's pick?" opener fires first (its `buttons`
    // is truthy, so rebuild-food.js's existing append-Explain block picks
    // it up with no changes there beyond adding this kind to its check).
    // Tapping "yes" arms the ACTUAL list as its own category_pick pending —
    // unchanged from how that already worked before this rework.
    if (ask.buttons === null) {
      const pending = serializePending({ need: 'category_which_pick', intent, categoryId: catId, folded });
      if (!pending) return null;
      return {
        kind: 'category_which_pick', key: catId,
        appearances: appearancesForCategory(catId, flagHits),
        coversTags, folded,
        body: ask.body, buttons: [{ id: CATEGORY_YES, title: "Yes, let's pick" }],
        rows: null, buttonLabel: null, fallbackSuffix: categoryFallbackSuffix(ask),
        pending, fields: {},
      };
    }

    const pending = serializePending({
      need: 'category_pick', intent, categoryId: catId,
      choices: ask.rows.map((r) => r.title),
      folded,
    });
    if (!pending) return null;
    return {
      kind: 'category_pick', key: catId,
      appearances: appearancesForCategory(catId, flagHits),
      // A category ask is about the tags it would START flagging — which is
      // what makes a peanut ask cover both a direct "Peanuts" line and a
      // "may contain peanuts" caution (verdict-eval reports the latter under
      // its subject tag for exactly this comparison).
      coversTags,
      folded,
      body: ask.body, buttons: ask.buttons, rows: ask.rows,
      buttonLabel: ask.buttonLabel, fallbackSuffix: categoryFallbackSuffix(ask),
      pending, fields: {},
    };
  };

  // 3. The ADD loop's opening rung — when this scan turned up SEVERAL things
  // the user could flag and none of them is covered yet.
  //
  // Sits above BOTH category asks and the tradition ask, because it is the
  // only one that covers everything at once: the label's allergens, its
  // tradition ingredients and its lifestyle ones, in a single exchange. A
  // category ask resolves exactly one dimension per scan, so a user with a
  // wheat and a sesame sensitivity would need several scans to express both.
  //
  // It does not weaken the safety ordering — the allergen is IN the list it
  // offers. And flagging an allium through it is precisely what triggers the
  // tradition question by its strong path, where nothing is inferred.
  //
  // Threshold is TWO, not one. A single flaggable ingredient is exactly what
  // the category ask already does well — one sharp question with a real
  // answer on it — and routing it through a picker would add a tap for
  // nothing. So: one → category ask, several → loop.
  //
  // Keyed in the ledger under ONE key (ADD_ASK_KEY, pending-registry.js), not
  // per-ingredient: the question is "do you want to configure right now", and
  // answering it about peanut answers it about wheat too.
  const flaggable = offerableFromScan(user, taggedIngredients);
  if (flaggable.length >= 2 && canAsk(ledger, ADD_ASK_KEY, ledgerScans(ledger))) {
    const pending = serializePending({ need: 'rule_add_offer', intent, choices: flaggable });
    if (pending) {
      // The verdict's own "⚠️ I also found:" block stands down whenever
      // THIS ask rides (verdict.js's askEnumerates, gated on
      // kind === 'rule_add_offer' — which is always true here), so nothing
      // has named these tags yet. Passing evald.allergens as alreadyNamed
      // used to be correct before askEnumerates existed; now it just
      // silently drops the names from both messages. Live bug, 2026-08-20:
      // "✅ Fits your rules / Want me to flag these from now on?" with no
      // mention of the wheat/milk that triggered the ask.
      const offer = buildAddOffer(flaggable);
      return {
        kind: 'rule_add_offer', key: ADD_ASK_KEY,
        appearances: ledgerScans(ledger),
        // Covers every tag it's about, so the verdict's own typed "flag X"
        // CTA stands down for all of them — the offer already names them.
        coversTags: flaggable,
        body: offer.body, buttons: offer.buttons,
        rows: null, buttonLabel: null, fallbackSuffix: '',
        pending, fields: {},
      };
    }
  }

  // 4. ALLERGY-tier category asks, above the tradition ask. Safety ordering:
  // a missed allergen can hurt someone, a missed tradition is annoying —
  // the principle ask-queue.js has always encoded, made explicit now that a
  // third ask sits between the two halves of that list.
  //
  // BELOW the add loop, though, and that is deliberate. The loop OFFERS the
  // allergen too, alongside everything else on the label, so it serves the
  // same safety purpose while resolving more in one exchange — and flagging
  // an allium through it is what reaches the tradition question by the
  // strong path. This single-allergen ask is for the scans where the loop
  // didn't fire.
  const allergyCat = findTriggeredCategory(
    user, flagHits, profile, currentScanTags || [], ledger, ALLERGY_PRIORITY
  );
  if (allergyCat) {
    const d = categoryDescriptor(allergyCat);
    if (d) return d;
  }

  // 5. TRADITION — the backup path. The primary ones are follow-ups after the
  // user flags onion/garlic/potato themselves (pending-registry.js), where
  // nothing is inferred; this catches people who never engage with those.
  //
  // Genuinely a backup. A qualifying product usually has 2+ flaggable
  // ingredients, so the add loop takes most of these turns — and that is the
  // better outcome, because flagging an allium through the loop reaches this
  // same question with nothing inferred. What's left for this branch is the
  // case the loop cannot serve: a user who has ALREADY flagged the alliums
  // (so they are no longer offerable) but still has no tradition set.
  //
  // `appearances: 0` IS DELIBERATE — ONE-SHOT, NOT the [0,3,8] backoff.
  // Documented here 2026-08-21 because it reads like an oversight and was
  // very nearly "fixed" into a repeating ask. canAsk's own contract:
  // "callers that have no meaningful appearance count ... pass 0 and get
  // once-ever behaviour for free, since the shown>=1 branch can then never
  // be satisfied." Passing 0 to both canAsk and `appearances` below is what
  // buys that, and it is the intended behaviour for THIS ask specifically:
  //
  //   - It asks about someone's RELIGION, off a label that says nothing
  //     about the person. The commit that built this (1b359f8) exists
  //     precisely because the previous version "asked nearly every new user
  //     about their religion off the back of a snack label" — a repeating
  //     schedule walks back toward that.
  //   - The label trigger is explicitly "a VOLUME CONTROL, not evidence"
  //     (same commit). A backoff clock measures accumulating evidence;
  //     there is none here to accumulate, which is exactly the case canAsk
  //     says to pass 0 for.
  //   - This is the BACKUP entry point. The two stronger ones (flagging an
  //     allium through the add loop, or typing "I don't eat potato") are
  //     follow-ups to something the user actually did, and neither is
  //     gated by this.
  //
  // The other asks that DO carry [0,3,8] (add loop, diet, categories) all
  // measure something real: scans seen, or hits on a specific tag.
  if (traditionAskEligible(user)
      && scanSuggestsTradition(taggedIngredients)
      && canAsk(ledger, TRADITION_ASK_KEY, 0)) {
    const pending = serializePending({ need: 'tradition_pick', intent });
    if (pending) {
      const ask = buildTraditionAsk();
      return {
        kind: 'tradition_pick', key: TRADITION_ASK_KEY, appearances: 0,
        // Covers the alliums it names, so the verdict's own typed CTA stands
        // down for them.
        coversTags: ['onion', 'garlic'],
        body: ask.body, buttons: ask.buttons,
        rows: null, buttonLabel: null, fallbackSuffix: '',
        pending, fields: {},
      };
    }
  }

  // 6. LIFESTYLE category asks — gluten, dairy, vegetarian, eggless, vegan.
  // Last because a missed one costs the least. currentScanTags is REQUIRED
  // for relevance: without it a category could fire on a scan totally
  // unrelated to it, because the cumulative flagHits count crossed its
  // threshold this turn for some other reason.
  const lifestyleCat = findTriggeredCategory(user, flagHits, profile, currentScanTags || [], ledger);
  if (lifestyleCat) {
    const d = categoryDescriptor(lifestyleCat);
    if (d) return d;
  }

  // 7. DIET PICK, second chance — for a user who has LEFT disclosure mode
  // without ever telling us a diet (2026-07-28, found live).
  //
  // Step 1 above is gated on `isDisclosure`, and flagging ANY rule — an
  // allergy, or onion through the add loop — ends disclosure mode. So the
  // moment someone configured anything, the diet question became
  // unreachable on this path forever. Live symptom: a user flagged onion,
  // and on the next scan got the tradition ask instead of the diet picker
  // they were still owed. Same "has a profile ≠ has a diet" confusion as the
  // receipt-line and CTA bugs fixed earlier today.
  //
  // Sits LAST, not beside step 1, and that placement is the point: for a
  // brand-new user the diet question outranks everything (without it every
  // verdict is a disclosure), but for someone already carrying rules it must
  // not preempt an allergy ask. Getting an allergy wrong can hurt them;
  // getting the diet late costs a scan.
  if (!hasConfirmedDiet(user) && canAsk(ledger, DIET_ASK_KEY, dietClock(ledger))) {
    const pending = serializePending({ need: 'diet_pick', intent });
    if (pending) {
      return {
        kind: 'diet_pick', key: DIET_ASK_KEY, appearances: dietClock(ledger), coversTags: [],
        body: DIET_PICKLIST.body,
        buttons: null,
        rows: DIET_PICKLIST.rows,
        buttonLabel: DIET_PICKLIST.buttonLabel,
        fallbackSuffix: DIET_FALLBACK_SUFFIX,
        pending,
        fields: { diet_ask_sent_at: now.toISOString() },
      };
    }
  }

  return null;
}
