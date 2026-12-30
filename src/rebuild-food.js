// Handles food questions (text) and label/product image scans.
// This is the default journey — everything that isn't claimed by another handler.

import { formatEventsForClaude, getCalendarCached } from './calendar.js';
import { callClaude, CLAUDE_UNAVAILABLE } from './claude.js';
import { sendMessage, sendList, sendButtons, sendCtaUrl, sendTemplate } from './whatsapp.js';
import { buildSelectModel } from './select-form.js';
import { createSession } from './select-session.js';
import {
  pickActionTemplate, explainButtonIndex, ACTION_TEMPLATE_BODY, ACTION_BUTTON_LABEL, TEMPLATE_LANGUAGE,
} from './scan-action-templates.js';
import { updateUser } from './database.js';
import { buildSystemPrompt, buildHistoryMessages, buildHistoryUpdate } from './utils.js';
import { searchProductIngredients } from './search.js';
import { validateUpcChecksum, productNamesRoughlyMatch, displayProductName, lookupByUpc, lookupIngredientsByName, resolveUncertainVeganStatus, findBrandOnlyCandidates, findVariantCandidates } from './off-lookup.js';
import { labelClaimClears } from './label-claims.js';
import { lookupUsdaByUpc, lookupUsdaByName } from './usda-lookup.js';
import { serializePending } from './pending.js';
import { DIET_PICKLIST, getCapabilitiesMenu, getWelcomeMessage } from './onboarding.js';
import { incrementFlagHits } from './category-ask.js';
import { loadLedger, recordScan, recordShown, saveLedger, canAsk, dietClock, DIET_ASK_KEY } from './ask-ledger.js';
import { nextAsk } from './next-ask.js';
import { buildFormOfferBody } from './rule-add.js';
import { scanSuggestsTradition, traditionAskEligible } from './tradition-ask.js';
import { effectiveRestrictions, hasConfirmedAllergy, hasConfirmedDiet } from './profiles.js';
import { settledCategories } from './allergen-relevance.js';
import { dietGapLine } from './diet-counterfactual.js';
// INGREDIENTS_JSON_INSTRUCTION is no longer used here — both image branches
// get ingredients from structured tool output (identify.js) rather than a
// JSON block appended to prose. Left exported in prompts.js for now; the
// parse path (parseIngredientsJson) still runs as a defensive no-op.
import { identifyImage, extractIngredientsFromLookup } from './identify.js';
import { decodeBarcodeWithVariants } from './barcode-decode.js';
import { parseIngredientsJson, parseProductNameLine, retagAgainstWatchlist,
         verifySplitPreservesTags, rawLabelReason, buildExtractionInput, tagsFromOffAdditives,
         tagsFromClassLabeledAdditives, tagsFromAllergensTags, tagsFromTracesTags } from './ingredient-tagging.js';
import { splitIngredientText, toTaggableEntries, LEADING_LABEL } from './ingredient-split.js';
import { parseContainsStatement, tagsFromContainsField } from './contains-statement.js';
import { findTagByExactAlias, findTagByAlias } from './watchlist.js';
import { evaluateVerdict, currentUncertain } from './verdict-eval.js';
import { takeFirstHit, isRestricted } from './profile-edit.js';
import { renderVerdict, renderPreparedFoodVerdict, verdictButtons, renderNoIngredientsFallback, BUTTON, explainButton, swapButtonApplies, asideLine, pickBtwFact, pickSwapNutrient } from './verdict.js';
import { lookupFatsecretFlags } from './fatsecret-lookup.js';
import { normalizeOff, normalizeUsda, evaluateClaims } from './nutrition-claims.js';
import { computePanelFacts } from './panel-facts.js';
import { suggestSwap, verifiedSwap } from './swap-suggestions.js';
import { pickSwapCategory, readCachedCandidates, warmCategoryCache, chooseSaferCandidate, candidateLabel } from './swap-discovery.js';
import { logScanHistory } from './scan-history.js';
import { readPendingPhoto, writePendingPhoto, deletePendingPhoto } from './pending-photo.js';
import { logAsk } from './ask-events.js';
import { buildCacheKey, getCachedVerdict, setCachedVerdict, newHardTags, mergeIngredients } from './verdict-cache.js';
import { writeWhySnapshot, generateWhySnapshotId } from './why-snapshot.js';
import { looksLikeAvoidanceStatement } from './edit-parser.js';
import { classifyYesNo } from './yes-no.js';


const TITHI_CLAIM_PATTERNS = [
  /\btoday\s+is\s+(a\s+)?(?:beej|bij|chaturdashi|chaumasi|paryushan(?:a)?|ekadashi|atthai|attham|chhath|punam|ashtami|nom|amavasya|purnima|fast day|tithi)\b/i,
  /\b(?:it\s+is|it'?s)\s+(?:beej|bij|chaturdashi|chaumasi|paryushan(?:a)?|ekadashi|atthai|attham|chhath|punam|ashtami|nom|amavasya|purnima)\b/i,
  /\bno food (?:should be eaten )?until tomorrow\b/i,
  /\btoday\s+is\s+a\s+fast(?:ing)?\s+day\b/i,
];

// Scan-failure recovery (UX review). Every failure message in the image
// path should hand the user a cheaper next action rather than a dead-end
// apology — typing the product name reaches the same verdict engine via
// OpenFoodFacts/search grounding, with no vision call at all.
const SCAN_FAILED_RETRY =
  `Couldn't read that one clearly\n\nTry a clearer photo — hold steady, get more light, and fill the frame with the *ingredients list*. Or just type the product name and I'll look it up instead.`;

// Tagging-empty TEXT question fallback (step 14, 2026-08-19): a typed message
// with no label, no resolvable product, and no tagged ingredients gets an
// honest ask for the real label instead of a training-data guess. Mirrors
// SCAN_FAILED_RETRY's "cheaper next action" rule — the same verdict engine is
// reachable via photo or pasted list.
// B40 (2026-09-17) — a PRONOUN is not a product name.
//
// Live: right after a scan the app says "Send a photo of the ingredients list
// ... and I'll confirm." The user typed the obvious follow-up, "is this
// vegan?", and the word **this** went to the product search, which returned
// "This is super superfood", "This isn't pork sausages" and "This isn't bacon
// rashers" — real products whose names happen to start with the word, offered
// to a vegan.
//
// Module-level because there are TWO lookup sites (the fast path and the
// post-tagging retry) and the first fix only covered one, which is how the
// picker still appeared in testing. Refusing the lookup drops the message onto
// the label ask — the same thing the app just requested — so the conversation
// stays coherent. Resolving "this" against the HELD PHOTO would be better
// still; that is a larger change, noted on the row rather than half-built.
const PRONOUN_QUERY_RE = /^(?:this|that|it|these|those|the product|this one|that one)$/i;
const isPronounQuery = (q) => !!q && PRONOUN_QUERY_RE.test(String(q).trim());

const ASK_FOR_LABEL =
  `I can only check ingredients from a real label\n\n`
  + `Send a photo of the *ingredients list* — or paste it here, like: Ingredients: sugar, salt, wheat flour.`;

// B29 (2026-09-17) — the honest answer when the message WAS about what someone
// avoids and nothing in it could be turned into a rule.
//
// Live: a vegetarian typed "I don't eat cold things" and got ASK_FOR_LABEL,
// which is about photographing a packet and says nothing about the rule that
// was never created. The pre-filter had fired, the parser had tried, and the
// failure was invisible. Sent only for an avoidance STATEMENT
// (looksLikeAvoidanceStatement) — never a question, so "can I eat gelatin?"
// still gets the label ask.
const COULD_NOT_PLACE_RULE =
  `I couldn't turn that into a rule — I can only flag specific foods and ingredients.\n\n`
  + `If there's something you avoid, name the food itself, like "flag onion for me", and I'll add it.`;

// Scan acknowledgement (PRD-verdict-message.md §3.8.1).
//
// A scan is a vision call plus a lookup plus an evaluation — several seconds
// during which we sent NOTHING. WhatsApp gives no spinner, no typing indicator
// we control, and no signal beyond two grey ticks, so for that whole window the
// user cannot tell "working" from "broken". This is the single most-hit moment
// in the product and it had no design at all.
//
// Rules, all of which matter:
//   - Fires on RECEIPT, before any work starts. Sending it after the lookup
//     would defeat its only purpose.
//   - Fire-and-forget via ctx.waitUntil, so it never adds latency to the reply
//     it is covering, and a WhatsApp hiccup here can never fail a scan.
//   - Exactly once per scan, and only for images. A typed question answers in
//     well under a second and needs no cover.
//   - No time estimate. "Just a few seconds" is a promise the p95 breaks.
//
// The 8-second follow-up in §3.8.1 is deliberately NOT built here. It needs a
// timer racing the main work, and a cancellation miss would double-message the
// user on the hot path — a worse failure than the silence it fixes. The ack
// already answers "did that send?", which is the question people actually have.
// Revisit if staging shows a fat tail.
// 👀 and not 🔍: the magnifier is already spoken for by the verdict's
// "🔍 Checked as:" line, and reusing it here would make an ack look like a
// result. Eyes read as "I'm looking at it right now", which is exactly the
// claim being made, and it stays outside the five sanctioned verdict symbols
// (verdict.js SYMBOL) — this is not a verdict and must not dress like one.
const SCAN_ACK = `Got it — reading the label… 👀`;

// context = { messageType, imagePromise, calendarEvents, t0, ctx }
// -- Post-first-scan diet ask (P1-39, F4) ---------------------------------
// The primary profiling path: right after a user's FIRST disclosure-mode
// verdict (never before value, per §4.5), spend the one ask on the diet
// picklist. Fires once per user, ever — diet_ask_sent_at is the persistent
// one-time marker (independent of whether they answer or skip). A SEPARATE
// message, appended after the verdict, never instead of it (P1-28). Only for
// disclosure-mode users — a confirmed profile (incl. legacy Jain) never sees
// this. Returns true when it actually sent (the caller's
// "never two asks in one turn" flag).
//
// Extracted from the packaged-label path so the PREPARED-FOOD branch can
// call it too: that branch returns before the label path's ask ever ran, so
// a user whose first-ever scan was a plate of food got a verdict and no
// profiling prompt at all, and (because the ask is gated on the first
// disclosure verdict) might not see one until they happened to scan a
// packaged label — an onboarding blackhole found in the profiling audit,
// 2026-07-24.
// Ledger-gated as of 2026-07-28, same as next-ask.js's step 1 — this path
// never runs nextAsk, so it has to consult and advance the SAME key itself or
// the two surfaces would keep separate budgets and the user would be asked
// twice as often as either intended.
async function maybeSendFirstScanDietAsk({ phone, user, intent, env, ctx, isDisclosure }) {
  if (!isDisclosure) return false;
  const ledger = loadLedger(user);
  const appearances = dietClock(ledger);
  if (!canAsk(ledger, DIET_ASK_KEY, appearances)) return false;
  const rec = serializePending({ need: 'diet_pick', intent });
  if (!rec) return false;
  await updateUser(phone, { pending_action: rec, diet_ask_sent_at: new Date().toISOString() }, env);
  await sendList(phone, DIET_PICKLIST.body, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, DIET_PICKLIST.fallbackText);
  // Its own write, never bundled with the profile fields above — a missing
  // ask_state column must not be able to fail the pending that arms the reply.
  await saveLedger(updateUser, phone, recordShown(ledger, DIET_ASK_KEY, appearances), env);
  logAsk(env, ctx, phone, 'diet_pick', 'shown');
  return true;
}

// WhatsApp's hard cap on an interactive message's body — button and list
// types share the same limit. sendButtons already degrades a failed send to
// plain text on ANY failure reason, but that's a blind fallback; checking
// here catches the ONE known, deterministic reason (a long verdict) before
// spending the round-trip, and keeps "why did this look different" mapped
// to "the message was long," not "something failed."
const MERGED_BODY_LIMIT = 1024;

// -- Merged verdict + diet-ask (onboarding redesign item 3, 2026-07-24) ---
// Rides the diet ask on the verdict's own message instead of a separate
// follow-up send — one notification, not two, for a user's first-ever
// disclosure verdict. Shows the REAL 8-row DIET_PICKLIST directly as this
// message's own list — not a single CTA button that reveals the list on a
// second tap. That two-step shape shipped first and was live-tested: a user
// reasonably read "reply, then get shown the checklist" as one step too
// many. One tap on any row now resolves the pick immediately, same as it
// always did. Typing still works too — "Or just type it" points straight
// at diet-allergy-parser.js's typed path.
//
// Falls back to the OLD two-message shape (verdict alone, then
// maybeSendFirstScanDietAsk's separate list) whenever the merged body would
// exceed MERGED_BODY_LIMIT — a disclosure verdict with several notable
// bullets, a promoted allergy line, and a long product name can genuinely
// get there, more easily now that the full picklist body rides along too,
// not just a short CTA line. Returns true only when an ask actually fired
// (the caller's own "never two asks in one turn" flag).
async function sendVerdictWithOptionalDietAsk({ phone, verdictMsg, user, intent, env, ctx, isDisclosure }) {
  const ledger = loadLedger(user);
  const appearances = dietClock(ledger);
  if (!isDisclosure || !canAsk(ledger, DIET_ASK_KEY, appearances)) {
    await sendMessage(phone, verdictMsg, env);
    return false;
  }

  const listBody = `${verdictMsg}\n\n${DIET_PICKLIST.body}`;
  if (listBody.length > MERGED_BODY_LIMIT) {
    await sendMessage(phone, verdictMsg, env);
    return maybeSendFirstScanDietAsk({ phone, user, intent, env, ctx, isDisclosure });
  }

  const rec = serializePending({ need: 'diet_pick', intent });
  if (!rec) {
    // Same defensive shape as maybeSendFirstScanDietAsk — an unserializable
    // pending must never block the verdict itself.
    await sendMessage(phone, verdictMsg, env);
    return false;
  }
  const fallbackText = `${listBody}\n\n${DIET_PICKLIST.rows.map((r) => `${r.id} — ${r.title}`).join('\n')}`;
  await updateUser(phone, { pending_action: rec, diet_ask_sent_at: new Date().toISOString() }, env);
  await sendList(phone, listBody, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, fallbackText);
  await saveLedger(updateUser, phone, recordShown(ledger, DIET_ASK_KEY, appearances), env);
  logAsk(env, ctx, phone, 'diet_pick', 'shown');
  return true;
}

// -- Generalized verdict + ask send (2026-07-27) --------------------------
// Rides WHICHEVER ask won (next-ask.js) on the verdict's own message — one
// notification, not two. This is sendVerdictWithOptionalDietAsk's shape
// generalized past the diet pick: the diet ask had been getting the merged
// treatment since 2026-07-24 while the variance and category asks still went
// out as a second, separate message two seconds behind the verdict.
//
// Ordering is deliberate and matters: the pending is persisted BEFORE the
// send, so a fast tap can never arrive at a user with no armed pending. The
// cost is that a failed send leaves a pending armed for a question the user
// never saw — which the pending TTLs already absorb, and which is far
// cheaper than dropping a real answer on the floor.
//
// Returns true only when the ask actually went out, so the caller knows
// whether to record it against the ledger.
// The always-available escape hatch (2026-07-28). A verdict that carries no
// ask has a FREE interactive slot — a WhatsApp message can hold buttons or a
// list, never both, so the turns where nothing is being asked are exactly the
// turns that can afford this at zero cost.
//
// It replaces a typed instruction ('Type "change my diet"') with one tap.
// Everything else worth doing in this app is tappable; this was the last
// affordance that made the user type a phrase, and the phrase was easy to get
// wrong ("my diet" opens the read-only view instead).
//
// The id IS the words, so a tap and a typed "set my diet" resolve through the
// SAME path — classify.js's RE_STRICTNESS_MENU already matches it, which is
// why this needs no new routing and no pending record of its own.
const SET_DIET_BUTTON = [{ id: 'Set my diet', title: 'Set my diet' }];

async function sendVerdictWithAsk({
  phone, verdictMsg, ask, env, offerDietButton = false, buttons = [], foldAskIntoHeadsUp = false,
  selectCta = null, isCleanPass = false,
}) {
  if (!ask) {
    if (offerDietButton) {
      // sendButtons degrades to plain text on any failure, so the verdict
      // itself can never be lost to this.
      //
      // The diet button still wins over the verdict's own row: someone with no
      // diet gets a disclosure rather than an answer, so "Set my diet" is worth
      // more to them than "Explain more". One row per message either way —
      // WhatsApp allows one action block.
      await sendButtons(phone, verdictMsg, SET_DIET_BUTTON, env);
      return false;
    }
    // §3.7's row. INGREDIENT_ENGINE_SPEC.md states the invariant directly:
    // "Explain more is already the one button present on every state." A lone
    // button is furniture ONLY on a genuinely clean ✅ pass (isCleanPass) —
    // there, showing just Explain more on every scan turns each one into an
    // interactive message for no gain, and the typed `why` still works.
    //
    // On any other state (❌, ❓, or a no-profile disclosure), a solo Explain
    // more is not furniture — it is the one way to see why, and it must not
    // depend on `Find a swap` also happening to qualify. Live bug (2026-08-19):
    // a flaky OFF nutrient lookup (branch A's piggy-backed nutriments call,
    // rebuild-food.js's scannedUpc block) made the swap button miss on a ❌
    // verdict, and because Explain more only rode along when buttons.length
    // was already >1, the whole button row silently disappeared with it — a
    // rejected product with no way to ask why short of typing "why" blind.
    if (buttons.length > 1 || !isCleanPass) {
      await sendButtons(phone, verdictMsg, buttons, env);
      return false;
    }
    await sendMessage(phone, verdictMsg, env);
    return false;
  }

  // selectCta.body carries the content-specific sentence (§10, §10.1) — the
  // 🚩 Allergy / 🍽 Tradition row(s) for a flag action (buildFormOfferBody,
  // rule-add.js), or the tradition ask's own body unchanged — which belongs
  // in the CONTENT message. The generic follow-up below (sendActionFollowUp)
  // never repeats it.
  //
  // `??`, not `||` (2026-08-22) — selectCta.body is deliberately '' for
  // diet_pick now (see its construction above), and `||` would have treated
  // that falsy empty string as "nothing set" and silently fallen back to
  // ask.body, undoing the fix. `??` only falls through on null/undefined.
  const askBody = selectCta?.body ?? ask.body;
  // Empty askBody means "the template says it all" — no trailing blank line
  // glued onto the verdict for nothing.
  const merged = (foldAskIntoHeadsUp || !askBody) ? verdictMsg : `${verdictMsg}\n\n${askBody}`;

  if (selectCta) {
    // Two-message shape (2026-08-15 rework — see scan-action-templates.js's
    // header for why): the content message carries NO buttons of its own —
    // every button lives on the short, generic follow-up sent right after,
    // via whichever pre-approved template matches what applies this turn.
    if (merged.length <= MERGED_BODY_LIMIT) {
      await sendMessage(phone, merged, env);
    } else {
      await sendMessage(phone, verdictMsg, env);
      // askBody can be '' now (diet_pick, above) — never send an empty
      // WhatsApp message just because the over-length branch fired.
      if (askBody) await sendMessage(phone, askBody, env);
    }
    await sendActionFollowUp(phone, selectCta, ask, env);
    return true;
  }

  // No selectCta (env.SELECT_FORM_ORIGIN unset, or session creation
  // failed) — the OLD single-message, native-button shape, unchanged.
  if (merged.length <= MERGED_BODY_LIMIT) {
    await sendAskBody(phone, merged, ask, env);
    return true;
  }
  // Too long to merge — the OLD two-message shape. A verdict with several
  // bullets, a promoted allergy line and a long product name genuinely
  // reaches the cap, and a blind truncation would cut the verdict itself.
  await sendMessage(phone, verdictMsg, env);
  await sendAskBody(phone, askBody, ask, env);
  return true;
}

// The short, generic action follow-up (2026-08-15 rework). Picks whichever
// of the 6 approved templates matches what applies THIS turn — a real swap?
// something worth explaining? — via pickActionTemplate, which is a lookup
// against values already known, never a guess. The two "neither applies"
// cells need no template: a single URL button is already a valid free-form
// message (sendCtaUrl).
//
// Falls all the way back to the OLD native ask (ask.buttons/ask.rows) if
// every WhatsApp send fails, so the question is never left unanswerable
// (§10.1: "the user must never be left with a question they cannot answer").
async function sendActionFollowUp(phone, selectCta, ask, env) {
  const { actionKind, hasSwap, hasExplain, url, token, whyScanId } = selectCta;
  const buttonLabel = ACTION_BUTTON_LABEL[actionKind];
  const templateName = pickActionTemplate(actionKind, hasSwap, hasExplain);
  const nativeFallback = () => sendAskBody(phone, ask.body, ask, env);

  if (!templateName) {
    await sendCtaUrl(phone, ACTION_TEMPLATE_BODY[actionKind], buttonLabel, url, env, nativeFallback);
    return;
  }

  // "Explain more"'s payload must carry THIS scan's id, or a tap resolves
  // nothing — see sendTemplate's own header for why nothing did this before.
  // whyScanId can be null (the snapshot write failed, or hasExplain was
  // true off asideLine alone with no scan behind it) — explainButton's own
  // bare-fallback convention applies here too: fall back to the phone-scoped
  // 'why' keyword rather than a scan id that points at nothing.
  const explainIndex = explainButtonIndex(hasSwap, hasExplain);
  const quickReplyOverrides = explainIndex != null
    ? [{ index: explainIndex, payload: whyScanId ? `why:${whyScanId}` : 'why' }]
    : [];

  const sent = await sendTemplate(phone, templateName, TEMPLATE_LANGUAGE, [], token, env, quickReplyOverrides);
  if (!sent) {
    // A template can fail for reasons a plain message never does — paused
    // for quality, rejected wording, a typo in the name — so this is a
    // real, expected fallback path, not just defensive padding.
    console.log(`[select-form] template_send_failed name=${templateName} — falling back to bare link`);
    await sendCtaUrl(phone, ACTION_TEMPLATE_BODY[actionKind], buttonLabel, url, env, nativeFallback);
  }
}

// Renders one ask against whatever body it ended up with (merged or alone).
// The ONLY caller left now that selectCta has its own two-message path
// above (sendActionFollowUp) — this is the OLD single-message, native-
// button shape: a diet picker list, a tradition ask's 3 buttons, or the add
// loop's Pick-them/Not-now pair. Reached when selectCta is null (origin
// unset, session creation failed) or as sendActionFollowUp's own last-resort
// fallback.
async function sendAskBody(phone, body, ask, env) {
  if (ask.buttons) {
    await sendButtons(phone, body, ask.buttons, env);
    return;
  }
  await sendList(phone, body, ask.buttonLabel, ask.rows, env, `${body}${ask.fallbackSuffix || ''}`);
}

export async function handleRebuildFood(phone, text, user, intent, env, context) {
  const { messageType, imagePromise, t0, ctx, isNewUser } = context;

  // -- Calendar data ---------------------------------------------------------
  // Only Jain users need it, and only when the query touches fasting/tithi/today.
  // Pure ingredient or label checks don't need upcoming events — skipping saves
  // tokens in the dynamic prompt block (the only block that isn't prompt-cached).
  // Always include calendar for Jain users — even plain food questions need
  // today's tithi status so Claude doesn't hallucinate yesterday's fast from history.
  //
  // LOADED HERE as of 2026-08-11, not handed in from worker.js's Phase 1. It
  // used to be fetched for every message from every user and then discarded by
  // this exact `needsCalendar` gate — and on a KV miss the fetch costs up to 5s
  // (calendar.js:53), which every non-Jain user was paying for nothing. See the
  // note at worker.js's Promise.all for the live trace that found it.
  //
  // Awaited rather than raced with anything: it is a KV read the midnight cron
  // keeps warm, so it is ~5ms in the normal case, and it must be present before
  // buildSystemPrompt runs below.
  const needsCalendar = user.religious_overlay === 'jain';
  const calendarData = needsCalendar
    ? formatEventsForClaude(await getCalendarCached(env), user.timezone, 3)
    : '';

  const m = calendarData.match(/TODAY_IS_TITHI:\s*true[\s\S]*?TODAY_TITHI_NAME:\s*(.+)/i);
  const tithiFact = m ? `Today is ${m[1].trim()}\n\n` : '';

  const profile = effectiveRestrictions(user);

  // The "is this healthy?" scripted deflection (P1-29d) was removed
  // 2026-08-15 — see docs/INGREDIENT_ENGINE_SPEC.md Cleanup C1. A bare
  // health question with no image and no named product falls through to
  // the same paths any other text question does: the known-ingredient fast
  // path just below if it names a single known tag, otherwise normal
  // routing. The IMAGE case is handled further down, after tagging.

  // -- Known-ingredient fast path, TEXT only (cost review) -------------------
  // Two engines can currently answer "is X okay for me" — the code-computed
  // one (image scans) and Claude prose (text questions) — grounded by the
  // same data but reasoning independently, which is a correctness risk for
  // a safety product (nothing guarantees they agree) as well as a cost one.
  // When a bare question resolves to a single KNOWN tag, answer with the
  // SAME evaluateVerdict/renderVerdict path image scans use — zero model
  // calls, and it can never disagree with what a scan of that ingredient
  // would say, because it's the identical computation.
  //
  // Deliberately conservative — this only ever SKIPS a call, never changes
  // what a question Claude would otherwise see gets answered with:
  //   - classify.js's food_text extraction already only fires for a narrow
  //     "is X" / "can I eat X" opener shape, so most free-form questions
  //     (substitutions, "why is X restricted", multi-part asks) never
  //     produce a food_text at all.
  //   - findTagByExactAlias requires the extracted phrase to EXACTLY equal
  //     a known tag id/alias — not "contains" (findTagByAlias's own
  //     containment step would misread "onion the same as garlic" as a
  //     bare onion question; exact match can't).
  //   - short + single-'?' guard catches a bare question tacked onto a
  //     longer message that happens to also raise something else.
  //   - falls through to normal Claude routing on ANY non-match.
  if (messageType === 'text' && intent.params.food_text) {
    const trimmed = text.trim();
    const looksBare = trimmed.length <= 50 && (trimmed.match(/\?/g) || []).length <= 1;
    const found = looksBare ? findTagByExactAlias(intent.params.food_text) : null;
    if (found) {
      const taggedIngredients = [{ name: intent.params.food_text.trim(), tag: found.id, confidence: 1, source: 'dictionary' }];
      const evald = evaluateVerdict(taggedIngredients, profile);
      // Same intro, same reasoning as the main pipeline's newUserIntro below
      // (W3, 2026-08-24) — this fast path bypasses that code entirely (no
      // Claude call, no tagging pipeline), so it needs its own copy of the
      // same gate or a new user whose first question hits this shortcut
      // ("is gelatin vegan?") gets neither the menu nor any introduction.
      const fastPathIntro = (isNewUser && messageType === 'text')
        ? `Hi, I'm Gut Checked 😄 I check every ingredient against your own rules.\n\n`
        : '';
      // Same settled-categories filter as the main pipeline below — this
      // fast path renders its own verdict, so it needs its own copy of the
      // gate or the same allergen would be dropped on a photo and kept on a
      // typed question about the same food.
      const verdictMsg = fastPathIntro + renderVerdict({
        ...evald, productName: null, settledAllergenCats: settledCategories(user),
      });

      // AWAITED, not ctx.waitUntil — and BEFORE the send. This snapshot is
      // what "why"/"Explain more" reads back, and a fire-and-forget write
      // gave no guarantee it existed by the time a fast tap arrived: on any
      // write hiccup (or just losing the race to WhatsApp's round trip),
      // "why" would silently answer from an earlier, unrelated scan's
      // snapshot with no error and no way to tell (live bug, 2026-08-15: a
      // peanut-allergy user's ❌ verdict was followed by "why" saying "fits
      // your rules"). The write is small and best-effort internally
      // (try/catch, never throws), so awaiting it costs one round trip, not
      // a new failure mode. This path sends no button (a plain sendMessage
      // below), so it doesn't need whyScanId threaded anywhere — the write
      // still lets a later TYPED "why" find it via the phone-scoped fallback.
      await writeWhySnapshot(env, phone, t0, {
        // This path only ever tags exactly the one food word asked about
        // (build step 12) — genuinely single-ingredient, not an omission.
        productName: null, taggedIngredients, singleIngredient: true,
        profile: { hasProfile: profile.hasProfile, profileLabel: profile.profileLabel, restrictions: profile.restrictions, overrides: profile.overrides },
      });
      await sendMessage(phone, verdictMsg, env);

      ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, text, verdictMsg), env));
      console.log(`[perf] known_ingredient_fast_path tag=${found.id} sent=${Date.now() - t0}ms TOTAL`);
      return true;
    }
  }

  // -- Build Claude messages --------------------------------------------------
  let claudeMessages = [];
  let searchSnippets = null;
  let scanBranch = null;
  let productName = null;
  let upcUsed = null; // set to the barcode digits when the OFF fast-path resolved (P1-29f)
  // A barcode observed on the package but NOT used to resolve ingredients —
  // branch A reads the label directly, which outranks any lookup. Recorded for
  // scan_history so scans still carry a durable product key.
  let scannedUpc = null;
  // C1 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): the PRIMARY photo's bytes, held at
  // function scope so the shared scan_history write further down (which also
  // serves TEXT questions that never had an image) can pass them to
  // logScanHistory, which computes the blur score inside its own deferred task
  // — never on the reply path. Set only in the image branch; stays null for text.
  let scanHistoryBase64 = null;
  // The RAW bytes of the photo just received this turn — not identifyBase64,
  // which on a combine turn is the FIRST (held) photo instead. Held at
  // function scope for the same reason scanHistoryBase64 is: the shared
  // useNewEngine block (SPEC_WEAK_SOURCE_2026-08-23.md §5) needs to re-arm
  // the pending-photo slot with THIS turn's photo on a weak-source exit,
  // same as branch A's own re-arm does, and that block runs after the
  // image-only `try` this photo's bytes were originally destructured inside
  // has already closed. Stays null for a text message.
  let currentPhotoBase64 = null;
  let currentPhotoMimeType = null;
  // Shared by every scan_history write below — 'barcode' when the UPC
  // fast-path resolved this scan, else the existing branch-based kind.
  // 'text_question' (build step 14, 2026-08-16) was already the documented
  // fourth value (migrations/006_scan_history.sql's own column comment) —
  // this is the first code path to actually write it, now that typed
  // ingredient questions can reach the code-computed engine below.
  const inputKind = () => (messageType === 'text' ? 'text_question' : (upcUsed ? 'barcode' : (scanBranch === 'B' ? 'product_front' : 'label_photo')));

  // ── Miss-rate instrumentation (2026-08-09, migration 022) ────────────────
  // The three numbers that decide what gets built next, and they cannot be
  // derived from what scan_history already stores:
  //
  //   barcode_present — a barcode was DETECTED on the photo, before the
  //     checksum ran. The existing `upc` column only holds barcodes that
  //     PASSED, so a barcode we saw and couldn't read is currently invisible
  //     — and "users do aim at barcodes, we just can't decode them" and
  //     "users don't photograph barcodes" are the same row today while
  //     pointing at opposite decisions (ship a real decoder, or don't).
  //
  //   lookup_source — which rank actually answered. input_kind collapses
  //     off_name and brave into 'product_front', so today there is no way to
  //     ask how often the free structured source beats the paid web one.
  //
  //   split_gate — 'clean' means the cheap path held. Anything else is the
  //     splitter asking for help, and the distribution of reasons says
  //     whether that is one bad label format or a design that doesn't hold.
  //
  // All three are nullable and written on the SAME row as the verdict, so
  // they can be sliced by outcome — a miss rate that is invisible on ✅ and
  // concentrated on ❌ is a different problem from one spread evenly.
  // Raw per-100g nutriment data from whichever structured source resolved —
  // the OFF `nutriments` object or the USDA `foodNutrients` array. Which
  // normalizer to use is derived from lookupSource at claim time, so only the
  // raw payload needs carrying here. Null for label photos and Brave, which
  // carry no nutriments — claims-vs-reality is a "we have the product" feature,
  // same population as the splitter.
  let productNutriments = null;
  let productIsLiquid = false;
  // OFF-only, from nutrition_data_prepared_per's mere presence — confirmed
  // live on a real Rooh Afza record, which carries BOTH an as-sold and an
  // as-prepared nutrition set. USDA has no equivalent field, so this stays
  // false (the safe default: no qualifier shown without positive evidence)
  // for any USDA-sourced scan.
  let productIsConcentrate = false;
  // OFF-only: a structured additives list (raw "en:e322" strings), independent
  // of whatever ingredient text the label or a search snippet produced. USDA
  // carries no equivalent field. Converted and merged into taggedIngredients
  // below, after retagAgainstWatchlist runs.
  let productAdditives = null;
  // OFF-only: the raw allergens_tags array (build step 8a follow-up) — OFF's
  // own pre-structured parse of the product's "Contains:" declaration.
  // Preferred over parseContainsStatement's regex when present; converted
  // and merged below, same place and same pattern as productAdditives.
  let productAllergensTags = null;
  // OFF-only: its "may contain" list (traces_tags), 2026-09-24 — see the
  // merge below the allergens one.
  let productTracesTags = null;
  // OFF-only: the category tree used to find swap candidates (swap-discovery.js).
  let productCategories = null;
  // OFF-only: the brand, used to keep a swap candidate to the same product line.
  let productBrand = null;
  // The raw ingredient text itself, kept ONLY for structured (OFF/USDA)
  // sources — same scope as productAdditives and the splitter. Feeds
  // tagsFromClassLabeledAdditives, which catches a class-labeled bare number
  // ("Acidity Regulator (330)") that neither ingredient-text alias matching
  // nor OFF's own structured additives_tags reliably catches (found by
  // testing against real Kurkure/Thums Up records, 2026-08-10). Excluded for
  // Brave, same reasoning as the splitter: arbitrary web text, and a
  // Brave-sourced verdict is already capped to weakSource/❓ regardless.
  let productRawIngredientsText = null;
  // Branch A (vision) only — the "Contains:" line as transcribed off the
  // photo itself, per SCAN_TOOL's contains_statement_text field. Kept
  // separate from productRawIngredientsText, which is scoped to structured
  // OFF/USDA sources and deliberately never populated on the vision path.
  let visionContainsStatementText = null;
  // Branch A only — the PRECAUTIONARY sentence, per SCAN_TOOL's
  // allergy_advisory_text. Separate field, separate variable, because the two
  // are separate claims: one says an allergen IS present, the other that it
  // may have been picked up. They get different tags downstream.
  let visionAdvisoryText = null;
  let barcodePresent = false;
  let lookupSource = null;
  let splitGate = null;
  // coverage.insufficient (build step, 2026-08-16, INGREDIENT_ENGINE_SPEC.md)
  // — branch A sets this from the vision panel_possibly_incomplete signal;
  // branch B's own splitGate (below) reports the same thing for a
  // structured source (truncated_tail/fragment_hyphen), read directly at
  // the evaluateVerdict call site rather than duplicated into this flag.
  let panelIncomplete = false;
  let response; // set here for image branch A; set after the block for B and text

  // TEXT ONLY, as of 2026-08-11. This used to be built for every message and
  // handed to identifyImage and extractIngredientsFromLookup as well — both of
  // which forced a tool call and could not use a word of it (see the
  // EXTRACTION_SYSTEM note in identify.js for why that was expensive rather
  // than merely wasteful). The prose Claude call at the bottom of this
  // function is now its only consumer, so an image scan no longer pays to
  // assemble ~7,600 tokens of prompt it will never send.
  //
  // The old comment here claimed "branch B reassigns after search results are
  // available" — it never did; nothing has ever reassigned this.
  const system = messageType === 'image'
    ? null
    : buildSystemPrompt(user, calendarData, '', null);

  // Set by Stage 1 when the photo's ingredient list was legible — bypasses the
  // prose INGREDIENTS_JSON parse further down. See docs/LOOKUP_ARCHITECTURE.
  let preExtractedIngredients = null;
  let productLookupAttempted = false;

  // -- Shared TEXT helpers (step 14, 2026-08-19) --------------------------
  // Both the pre-Claude bare-product fast path (step 15b) and the
  // post-tagging retry below apply a resolved OFF/USDA hit through the SAME
  // split/extract wiring — one copy, so the two can't drift.
  const applyProductLookupHit = async ({ hit, byName, usdaByName, queryName }) => {
    lookupSource = byName ? 'off_name' : 'usda_name';
    productName = hit.productName || queryName;
    productNutriments = hit.nutriments || null;
    productIsLiquid = !!hit.isLiquid;
    productIsConcentrate = !!hit.isConcentrate;
    productAdditives = byName?.additivesTags || null;
    productAllergensTags = byName?.allergensTags || null;
    productTracesTags = byName?.tracesTags || null;
    productCategories = byName?.categoriesTags || null;
    productBrand = byName?.brands || usdaByName?.brand || null;
    searchSnippets = hit.ingredientsText;
    productRawIngredientsText = hit.ingredientsText;

    const split = splitIngredientText(hit.ingredientsText);
    let extractionInput = hit.ingredientsText;
    let structuredSplit = null;
    if (split.usable) {
      structuredSplit = split;
      const verification = verifySplitPreservesTags(hit.ingredientsText, split.ingredients);
      const reason = rawLabelReason(split, verification);
      extractionInput = buildExtractionInput(hit.ingredientsText, split, reason);
      splitGate = reason || 'clean';
      console.log(`[split] items=${split.ingredients.length} gate=${splitGate} source=${lookupSource}`);
    } else {
      splitGate = 'unusable';
      console.log(`[split] unusable warnings=${split.warnings.join(',')}`);
    }

    const extracted = await extractIngredientsFromLookup({
      productName, snippets: extractionInput, env, ctx,
    });
    if (extracted !== null) {
      // Same model-veto-override as branch B: a structured source's
      // ingredient list is an ingredient list by definition, so a
      // `false`/empty extraction is the cheap model outvoting the
      // splitter, not real evidence there's nothing here.
      if (!extracted.ingredients.length && structuredSplit) {
        extracted.ingredients = structuredSplit.ingredients.map((i) => ({
          name: i.name, tag: null, confidence: null, position: i.position, bucket: i.bucket,
        }));
        console.log(`[extract] model_veto_overridden source=${lookupSource} items=${extracted.ingredients.length}`);
      }
      if (extracted.ingredients.length) {
        productName = extracted.productName || productName;
        preExtractedIngredients = extracted.ingredients;
        response = '';
        console.log(`[text] product_lookup_hit name="${queryName}" resolved="${productName}" ingredients=${extracted.ingredients.length} latency=${Date.now() - t0}ms`);
        return true;
      }
    }
    return false;
  };

  // A confirmed brand-only miss ("Oreo" with several real, distinct
  // products under the brand) asks which one, never guesses. Returns true
  // once the picker is on screen.
  const offerProductPick = async (queryName, candidates) => {
    // B40 (2026-09-17) — never offer a product the user's own diet rejects.
    //
    // Live: a VEGAN typed "is this vegan?" and was handed a picker containing
    // "This isn't pork sausages" and "This isn't bacon rashers". Whatever
    // produced the query, a list of things to scan should not include food the
    // profile already refuses — the app would answer ❌ the moment they tapped
    // one.
    //
    // Judged on the candidate NAME through the same watchlist the verdict uses
    // (findTagByAlias tags both of those `pork`), then through isRestricted,
    // which is the one definition of "is this off-limits for this user". A name
    // that resolves to nothing is kept: unknown is not the same as unsafe, and
    // dropping those would hide real products.
    //
    // If filtering would empty the list, the unfiltered list is shown rather
    // than a dead end — better a slightly wrong menu than no way forward.
    const allowedCandidates = candidates.filter((name) => {
      const tag = findTagByAlias(name)?.id;
      return !tag || !isRestricted(user, tag);
    });
    const shown = allowedCandidates.length ? allowedCandidates : candidates;
    const rows = shown.map((name) => ({ id: name, title: name.slice(0, 24) }));
    const rec = serializePending({ need: 'product_pick', intent, choices: shown });
    if (!rec) return false;
    await sendList(
      phone,
      `Which one did you mean by "${queryName}"? Not on the list? Type it out, like "coca cola zero".`,
      'Pick one',
      rows,
      env,
      shown.map((n) => `- ${n}`).join('\n')
        + `\n\nNot on the list? Type it out, like "coca cola zero".`
    );
    await updateUser(phone, { pending_action: rec }, env);
    console.log(`[text] product_pick_offered name="${queryName}" candidates=${candidates.length}`);
    return true;
  };

  if (messageType === 'image') {
    // Cover the silence before any work begins — see SCAN_ACK. Deliberately
    // not awaited: this must not sit in front of the verdict it is covering,
    // and a send failure here is cosmetic, so it must never fail the scan.
    const ackTask = sendMessage(phone, SCAN_ACK, env)
      .catch((err) => console.log(`[image] ack_failed err=${err.message}`));
    if (ctx) ctx.waitUntil(ackTask);

    try {
      const { base64, mimeType } = await imagePromise;
      currentPhotoBase64 = base64;
      currentPhotoMimeType = mimeType;
      console.log(`[perf] image_ready=${Date.now() - t0}ms`);

      // -- STAGE 1: extract everything visible, one structured call ----------
      // Replaces the old three-call prose-branching tree (see identify.js).
      // Returns every field it can determine; no field can make another
      // unreachable, which is what made a legible barcode invisible whenever
      // name extraction happened to fail.
      console.log(`[perf] claude_start=${Date.now() - t0}ms`);

      // -- Speculative barcode lookup (perf review 2026-08-11) --------------
      // The local wasm decoder runs alongside the vision call and typically
      // finishes ~200ms in, against ~4s for the model. Until now its result
      // sat idle behind Promise.all, so the OpenFoodFacts lookup it enables
      // could not begin until the vision call returned — a ~500-800ms serial
      // hop that had no reason to be serial.
      //
      // Starting it here hides that hop entirely inside the vision call.
      // Branch B awaits this promise instead of issuing its own request.
      //
      // Cost of speculating: on a branch-A scan (ingredient list legible) the
      // lookup is never needed, so a photo carrying a decodable barcode spends
      // ONE extra OpenFoodFacts request. That is the honest price of not
      // knowing which branch we are on until the model answers. It keeps the
      // per-scan OFF budget inside the bound MEMORY.md §5 set (3), and
      // lookupByUpc is KV-cached, so a re-scan of the same packet pays nothing.
      //
      // No .catch here: lookupByUpc already returns null on any failure, and
      // the promise is always consumed via await below.
      // coverage.insufficient follow-up — a photo arriving after the "send a
      // clearer picture" ask is treated as the REST of the same label, not a
      // new scan: the first photo's bytes sit in a pending_photos Supabase
      // row (one per phone, 2-min TTL, migration 027; shrunk from 10 min
      // 2026-08-24, docs/SPEC_PHOTO_COMBINE_IDENTITY_CHECK_2026-08-24.md
      // phase 1 — see pending-photo.js) and are combined with
      // the follow-up into ONE vision call.
      //
      // 2026-08-18, moved off KV + the history_1_a marker gate. The old
      // design gated the read on `user.history_1_a` containing the ask's
      // marker text — a KV-cached field worker.js never reconciles from
      // Supabase, so a stale value silently skipped the combine. Now the
      // question "is there a photo worth combining" is asked directly of the
      // row: every photo attempts readPendingPhoto (cheap, one indexed
      // lookup); a live row combines, no row (expired, or never written)
      // degrades to an ordinary fresh scan — never a crash. Postgres's
      // read-your-writes consistency also closes the ~60s KV edge-cache gap
      // that could hide the write from a fast follow-up.
      //
      // No new pending_action state: `pending.js`'s ALLOWED_NEEDS is a
      // small, deliberately closed vocabulary, and this doesn't need its
      // own entry there — a plain table row with a TTL is a better fit for
      // "hold these bytes for a few minutes".
      let identifyBase64 = base64;
      let identifyMimeType = mimeType;
      let secondImage = null;
      let combinedWithPending = false;
      // C1: hold the primary photo for the deferred blur telemetry write.
      scanHistoryBase64 = identifyBase64;
      const first = await readPendingPhoto(env, phone);
      if (first?.base64 && first?.mimeType) {
        // Phase 2 of the identity-check spec (2026-08-24,
        // docs/SPEC_PHOTO_COMBINE_IDENTITY_CHECK_2026-08-24.md §3) — the
        // deterministic gate. Only decode the NEW photo's barcode when the
        // held row actually has one to compare against; nothing to gain
        // otherwise, and this is a real ~200ms local decode, not free.
        // Two DIFFERENT valid barcodes is proof of two different products —
        // no model judgment needed. Everything else (either barcode absent,
        // or both present and matching) falls through to today's default:
        // combine, same as before this spec. §3.5 is deliberate — phase 2
        // only ever REMOVES a merge a barcode can prove wrong; it never
        // refuses one it can't judge.
        let provenMismatch = false;
        if (first.barcode) {
          const newPhotoBarcode = await decodeBarcodeWithVariants(base64);
          if (newPhotoBarcode && validateUpcChecksum(newPhotoBarcode) && newPhotoBarcode !== first.barcode) {
            provenMismatch = true;
          }
        }
        if (provenMismatch) {
          // §3.6 — the held row is stale BY DEFINITION once proven to be a
          // different product. Deleted, not left to be re-checked against
          // the NEXT photo too — this is also what keeps the "two rounds
          // then stop" retry counter (SPEC_WEAK_SOURCE_2026-08-23.md §6)
          // meaningful per-product: a dropped mismatch starts a clean round
          // 1 for the new product, rather than an unbounded loop of
          // never-counted mismatches (spec §5.3).
          console.log(`[coverage] combine_barcode_mismatch`);
          await deletePendingPhoto(env, phone);
          // identifyBase64/mimeType/secondImage/combinedWithPending all stay
          // at their defaults above — this scan reads ONLY the new photo,
          // exactly like an ordinary fresh scan with nothing pending.
        } else {
          identifyBase64 = first.base64;
          identifyMimeType = first.mimeType;
          secondImage = { base64, mimeType }; // this NEW photo is the follow-up
          combinedWithPending = true;
          console.log(`[coverage] combining_with_pending_photo`);
        }
      }

      let speculativeUpc = null;
      let speculativeLookup = null;
      const scan = await identifyImage({
        base64: identifyBase64, mimeType: identifyMimeType, secondImage, caption: text, env, ctx,
        onBarcode: (digits) => {
          if (!validateUpcChecksum(digits)) return;
          speculativeUpc = digits;
          speculativeLookup = lookupByUpc(digits, env);
          // Registered so it survives the paths that never consume it. On
          // branch A (label legible) nothing awaits this promise, and without
          // waitUntil the runtime is free to cancel it mid-flight when the
          // reply is sent. Letting it finish costs nothing and warms
          // lookupByUpc's own KV entry (`off:<upc>`), so if this same packet
          // is photographed again later and the ingredient text is NOT legible
          // that time, the lookup is already a cache hit. Awaiting a promise
          // twice is harmless, so branch B still consumes this one directly.
          ctx.waitUntil(speculativeLookup);
          console.log(`[perf] speculative_upc_start=${Date.now() - t0}ms upc=${digits}`);
        },
      });
      console.log(`[perf] claude_done=${Date.now() - t0}ms`);

      // API failure. NOT a bare apology (UX review): the user is usually
      // standing in a store holding the product, and "try again later"
      // strands them there. Route to the cheaper paths we already have —
      // a re-shot photo, or a typed product name, which goes through
      // OpenFoodFacts/search grounding instead of a vision call.
      if (scan === null) {
        await sendMessage(phone, SCAN_FAILED_RETRY, env);
        return true;
      }

      productName = scan.productName;

      if (scan.kind === 'prepared_food' && !scan.ingredientsLegible) {
        // Branch C (P1-29a): prepared/cooked food, not a packaged label. Render
        // immediately — deterministic, always uncertain, no second Claude call,
        // no evaluateVerdict (renderPreparedFoodVerdict never touches it, so
        // there's no path to a hard ✅/❌ here even if parsing gives odd input).
        const dishName = scan.dishName || 'This dish';
        const typicalConcerns = scan.typicalConcerns;
        console.log(`[image] branch=C dish="${dishName}" concerns=${typicalConcerns.length} latency=${Date.now() - t0}ms`);

        const msg = renderPreparedFoodVerdict({
          dishName, typicalConcerns, productName: null,
          profileLabel: profile.profileLabel, profileParts: profile.profileParts,
        });

        logScanHistory(env, ctx, phone, {
          input_kind: 'prepared_food',
          product_name: dishName,
          flagged_tags: [],
          verdict: 'uncertain',
          profile_snapshot: profile.profileLabel ? [profile.profileLabel] : [],
        }, scanHistoryBase64);

        const historyQuestion = `[sent a photo of ${dishName}]`;
        ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, msg), env));

        // A prepared-food photo is still a first scan — it must be able to
        // start onboarding, or a user whose first photo is a plate of food
        // never gets asked their diet at all. `profile.hasProfile` is the
        // disclosure test here (this branch never computes an evald). Merges
        // the diet ask onto this same send (item 3), same as the packaged-
        // label path — must run BEFORE any other send in this branch, but
        // nothing else here sends anything, so this can just replace the
        // plain sendMessage directly.
        await sendVerdictWithOptionalDietAsk({
          phone, verdictMsg: msg, user, intent, env, ctx, isDisclosure: !profile.hasProfile,
        });

        console.log(`[perf] sent=${Date.now() - t0}ms TOTAL branch=C`);
        return true;
      }

      if (scan.ingredientsLegible) {
        // Branch A: the ingredient list was readable in the photo. This is the
        // strongest source there is — it's the actual formulation of the actual
        // package in the user's hand, not a database's guess at which regional
        // variant they're holding. Nothing below may override it.
        //
        // No second call: the verdict is computed in code from these tags by
        // evaluateVerdict/renderVerdict further down. The old flow asked Claude
        // for prose here too (max_tokens 900) and then discarded it whenever
        // tagging succeeded — the rendered verdict never used it.
        scanBranch = 'A';
        preExtractedIngredients = scan.ingredients;
        // Vision-path CONTAINS line (build step 8a follow-up) — SCAN_TOOL's
        // own contains_statement_text field, merged into taggedIngredients
        // further down alongside the OFF/USDA-path CONTAINS merge.
        visionContainsStatementText = scan.containsStatementText || null;
        visionAdvisoryText = scan.allergyAdvisoryText || null;
        // coverage.insufficient — a real list WAS read, but the panel may
        // have continued past what's visible. Read by evaluateVerdict below.
        panelIncomplete = scan.panelIncomplete;
        // A pending first photo just used above is consumed either way —
        // never combined a third time, and never left around to be
        // mistakenly reused by an unrelated later scan.
        if (combinedWithPending) await deletePendingPhoto(env, phone);
        // Re-arm with the MOST RECENT photo's bytes if still incomplete —
        // bounded to combining the two most recent photos at once, never
        // accumulating three+. A user who needs a third round gets asked
        // again, same as the first time. The upsert replaces, so a THIRD
        // photo never appends. Awaited (2026-08-18): this write feeds a
        // near-term read by the very next photo, so it must land before the
        // reply goes out.
        if (panelIncomplete) {
          // productName/barcode stored alongside the bytes (2026-08-24,
          // phase 2 of the identity-check spec) so a LATER combine can check
          // identity before trusting the merge — see readPendingPhoto's own
          // use, above. scan.barcode is validated the same way scannedUpc
          // gets validated just below; scannedUpc itself isn't set yet at
          // this point in the function.
          const validatedBarcode = (scan.barcode && validateUpcChecksum(scan.barcode)) ? scan.barcode : null;
          await writePendingPhoto(env, phone, { base64, mimeType, productName, barcode: validatedBarcode });
        }
        response = '';
        // A barcode read off the same photo is NOT used for the verdict — the
        // label in hand outranks any database. But it is the durable product
        // key, so record it for scan_history. Kept separate from upcUsed so
        // inputKind() still reports this as a label photo, not a barcode scan.
        if (scan.barcode && validateUpcChecksum(scan.barcode)) scannedUpc = scan.barcode;
        // Detected, not decoded-and-verified: scannedUpc above requires a
        // passing checksum, and the whole point of this field is to count the
        // ones that fail.
        barcodePresent = !!scan.barcode;
        lookupSource = 'label';
        console.log(`[image] branch=A ingredients=${scan.ingredients.length} upc=${scannedUpc || 'none'} latency=${Date.now() - t0}ms`);
        // Staging-only extraction log, same gate and same reason as
        // LOG_REPLIES in whatsapp.js: the ingredient list the model returned is
        // the ONLY way to tell a transcript from a fabrication after the fact,
        // and P7 (docs/SPEC_BUG_FIXES_2026-09-15.md) was invisible until it was
        // printed — three scans of one photo produced three different lists,
        // none matching the packet, while every coverage signal reported the
        // panel as legible and complete. Off in production: it puts raw label
        // text in the logs, and a scan's ingredient list is user data.
        if (env.LOG_EXTRACTION === 'true') {
          console.log(`[extract] n=${scan.ingredients.length} items=${JSON.stringify(scan.ingredients.map((i) => i.name))}`);
        }

        // Name-only cross-check (2026-08-14): the ingredient list above stays
        // photo-sourced no matter what — this only fills in the NAME. A decoded
        // barcode already paid for a lookup (speculativeLookup, fired alongside
        // the vision call), so reusing it here costs nothing. Never touches
        // ingredients/verdict, so a wrong OFF match here is cosmetic, not a
        // safety issue — unlike branch B, no name-match gate.
        //
        // THE BARCODE WINS OUTRIGHT, whatever the vision call read (widened
        // same day it shipped). This first gated on the vision name looking
        // like a fragment (under 3 words), which assumed a long name is a
        // trustworthy one. It is not: the same Culture Pop can, photographed
        // from the back, produced "slightly sweet", "Culture Pop slightly
        // sweet", "Organic Juice Blend" and "Culture Pop Organic Juice Blend"
        // across four scans — the last two long enough to clear that gate, and
        // every one of them wrong. The front label was never in frame; the
        // model was filling the gap from ingredients and partial letters.
        //
        // A UPC is exact identity, so OFF's name for it can be GENERIC but
        // cannot be WRONG — here "Culture Pop Soda", true but missing the
        // Orange Mango & Lime the front says. The vision name can be, and was,
        // specific and invented. This app's whole posture is that omitting
        // beats guessing (see identify.js's schema), and a header naming a
        // flavour the user is not holding is the guess that matters: it says
        // we checked a different can than the one in their hand.
        //
        // The cost, stated honestly: when OFF's record is terser than a clean
        // front-of-pack read, the header gets less specific than it could have
        // been. Worth it — that case loses detail, the other case loses trust.
        if (scannedUpc) {
          // Snapshot BEFORE the name upgrade below can overwrite productName —
          // the nutriments gate a few lines down compares against the vision
          // model's own read, and comparing offForName against itself once
          // productName has already become offForName's name would always
          // trivially pass.
          const visionName = productName;
          const offForName = (speculativeLookup && speculativeUpc === scannedUpc)
            ? await speculativeLookup
            : await lookupByUpc(scannedUpc, env);
          const betterName = offForName && displayProductName(offForName);
          if (betterName && betterName !== productName) {
            console.log(`[image] branch=A name_upgraded from="${productName || ''}" to="${betterName}" upc=${scannedUpc}`);
            productName = betterName;
            productBrand = productBrand || offForName.brands || null;
          }
          // Nutriments (2026-08-17) — this lookup was already paid for and, until
          // now, only its NAME was kept; the nutrition_facts panel it also carries
          // was thrown away, so every branch-A scan with a legible ingredient list
          // silently lost the Wellness/"Worth knowing" line and claims-vs-reality,
          // even when a barcode was decoded and OFF answered (live example: Culture
          // Pop Soda — ingredients=8 tagged=0, correct, but no sugar content either,
          // because productNutriments was never set here).
          //
          // Gated on nameOk unlike the name upgrade above: a generic-but-real name
          // is harmless to show, but a wrong OFF record's sugar/sodium numbers read
          // as a specific claim about THIS can, so the same match check branch B
          // uses before trusting any of its OFF fields applies here too.
          const nutrimentsOk = offForName
            && (!visionName
              || productNamesRoughlyMatch(offForName.productName, visionName)
              || productNamesRoughlyMatch(offForName.brands, visionName));
          if (nutrimentsOk) {
            productNutriments = offForName.nutriments || null;
            productIsLiquid = !!offForName.isLiquid;
            productIsConcentrate = !!offForName.isConcentrate;
          }
        }
      } else {
        // Branch B: no readable ingredient list. Resolve them from an external
        // source, ranked by identity strength — a barcode is exact, a name is
        // fuzzy, a web snippet is marketing copy.
        scanBranch = 'B';
        console.log(`[image] branch=B product="${productName || ''}" barcode=${scan.barcode || 'none'} latency=${Date.now() - t0}ms`);

        let snippets = null;

        // -- Ranks 2 & 3: the two BARCODE lookups, fired together ----------
        // Reachable on ANY photo carrying a barcode, not only one that also
        // yielded a product name. That nesting is what made a legible barcode
        // invisible when name extraction failed (2026-07-26).
        //
        // OFF and USDA are keyed on the SAME digits and neither informs the
        // other, so running them in sequence bought nothing but a round trip
        // (~500-800ms). They now go out together and the RANKING is applied to
        // the results instead of to the requests: OFF still wins whenever it
        // answers, exactly as before — USDA is only read when OFF misses or
        // fails its name gate. Ordering behaviour is unchanged; only the
        // waiting is.
        //
        // The price is one wasted USDA request whenever OFF answers. That is
        // the deliberate trade: USDA's free tier is 1,000 requests/hour and a
        // scan is one request, where the second-long serial hop was paid by a
        // user standing in a shop aisle.
        const barcode = scan.barcode;
        barcodePresent = !!barcode;
        // Hoisted above the barcode block so the USDA branch inside it can set
        // this — `structured` further down reads it to decide whether the
        // local splitter runs.
        let usdaUsed = false;
        if (barcode && validateUpcChecksum(barcode)) {
          // Reuse the lookup already in flight since the local decode landed,
          // ~4s ago, rather than issuing a second identical request. Falls
          // back to a fresh call if the model's digits somehow won over the
          // decoder's (normalise() prefers the decoder, so this is defensive).
          const offPromise = (speculativeLookup && speculativeUpc === barcode)
            ? speculativeLookup
            : lookupByUpc(barcode, env);
          if (!speculativeLookup || speculativeUpc !== barcode) {
            console.log(`[perf] speculative_upc_unused=${speculativeUpc || 'none'} actual=${barcode}`);
          }
          const [offResult, usdaResult] = await Promise.all([
            offPromise,
            lookupUsdaByUpc(barcode, env),
          ]);
          // The name cross-check only applies when we HAVE a name to check
          // against. On a barcode-only photo there's nothing to compare, and
          // the checksum plus OFF's own record is the identity — refusing it
          // for lack of a second signal would reject the strongest input the
          // user can give us.
          //
          // Checked against OFF's BRAND as well as its product_name (2026-08-10).
          // OFF's product_name is often the FDA statement of identity, not the
          // name on the front of the box, so a correct barcode was being
          // rejected for a name the package never prints: a Kettle bag decoded
          // cleanly to 0084114901941, whose OFF record is
          // brands="Kettle" / product_name="Air Fried Sea salt and vinegar" —
          // no word in common with the "Kettle Brand" read off the front, so a
          // real match was thrown away.
          //
          // This widens the gate, so it is worth being explicit that the gate
          // still bites where it must: the SAME night, an Amul Butter photo
          // decoded to 7622201428501, which is an OREO record. Brand "Oreo"
          // shares nothing with "Amul Butter", so that one is still refused —
          // which is the whole point, because the decoder had locked onto a
          // different product's barcode sitting in the frame.
          const nameOk = !productName
            || productNamesRoughlyMatch(offResult?.productName, productName)
            || productNamesRoughlyMatch(offResult?.brands, productName);
          if (offResult && nameOk) {
            console.log(`[upc] hit upc=${barcode} product="${offResult.productName}" brand="${offResult.brands || ''}"`);
            snippets = offResult.ingredientsText;
            productNutriments = offResult.nutriments || null;
            productIsLiquid = !!offResult.isLiquid;
            productIsConcentrate = !!offResult.isConcentrate;
            productAdditives = offResult.additivesTags || null;
            productAllergensTags = offResult.allergensTags || null;
            productTracesTags = offResult.tracesTags || null;
            productCategories = offResult.categoriesTags || null;
            productBrand = offResult.brands || null;
            upcUsed = barcode;
            lookupSource = 'upc';
            // displayProductName, not the raw product_name: on a barcode-only photo
            // this string IS the verdict header, and OFF's product_name can be
            // a 70-character legal description (see off-lookup.js).
            //
            // OFF WINS OVER THE VISION NAME (2026-08-14), where this was
            // `productName || displayProductName(...)` and vision won. Same
            // reasoning, same live can, as the branch-A cross-check above: a
            // UPC is exact identity, so this name can be generic but not
            // wrong, where the vision read can be — and was — specific and
            // invented. The Culture Pop can, on the scan where its ingredient
            // panel came out illegible, reported "Culture Pop Sparkling Juice
            // Drink" from the front while THIS lookup was simultaneously
            // returning the correct "culture pop soda"; the old precedence
            // threw the right answer away.
            //
            // Deliberately AFTER the nameOk gate above, which still tests the
            // VISION name — that gate's whole job is catching a barcode that
            // decoded off a different product in the frame, and it can only do
            // that by comparing against what the photo actually showed.
            productName = displayProductName(offResult) || productName;
          } else {
            console.log(`[upc] miss upc=${barcode} reason=${offResult ? 'name_mismatch' : 'off_miss'}`);
            // -- Rank 3: USDA by barcode, only once OFF has declined --------
            // Below OFF-by-barcode, above everything by name: USDA is FDA
            // label data for US products, so on a UPC it is a strong, exact
            // source — but it lacks OFF's English/contributor-language split
            // and its analysis tags, so OFF still leads. Same relaxed identity
            // as the OFF barcode path: a UPC IS the product, so no name gate.
            // USDA sources are treated as `structured` below, so the local
            // splitter runs on them.
            //
            // This reads a result that was already fetched in parallel above.
            // The CONDITION for using it is unchanged — OFF missed — so a
            // scan that OFF can answer still never sees USDA data.
            if (usdaResult) {
              snippets = usdaResult.ingredientsText;
              productNutriments = usdaResult.nutriments || null;
              productIsLiquid = !!usdaResult.isLiquid;
              usdaUsed = true;
              // USDA carries brand too (usda-lookup.js's `brand: brandOf(match)`)
              // — without this a USDA-by-barcode scan could never produce a
              // same-brand swap, since swap-discovery.js's brand filter would
              // have nothing to match on. USDA has no category-tree equivalent
              // of OFF's categories_tags, so productCategories stays OFF-only;
              // that scan just doesn't get a swap category, which is an honest
              // degrade, not a bug.
              productBrand = productBrand || usdaResult.brand || null;
              upcUsed = upcUsed || barcode; // durable product key, same as OFF's
              lookupSource = 'usda_upc';
              // Same split as OFF, same fix: USDA's `description` is FDA label
              // text, so barcode 0077948009068 is "CORN TORTILLA CHIPS, CORN"
              // while the bag says CALIDAD, which lives in brandName.
              //
              // Also barcode-exact, so it takes the vision name for the same
              // reason the OFF branch above does (2026-08-14).
              productName = displayProductName(usdaResult) || productName;
            }
          }
        } else if (barcode) {
          console.log(`[upc] miss upc=${barcode} reason=checksum_failed`);
        }

        // -- Ranks 4 & 4b: the two BY-NAME lookups, fired together ---------
        // Same reasoning as the barcode pair above: one query string, two
        // independent sources, no reason for the second to wait on the first.
        // OFF still wins whenever it answers; USDA is only read when OFF
        // declines. One wasted USDA request when OFF hits, in exchange for
        // dropping a second serial round trip off the slowest branch.
        //
        // Rank 4 (OFF) is gated on the STRICT brand+token matcher, not the
        // loose one the barcode path uses — here the name is the only identity
        // signal, so a loose match would render another product's label as
        // this one's.
        //
        // Rank 4b (USDA) uses productNamesExactlyMatch unchanged (inside
        // usda-lookup.js), not a looser USDA-specific rule — a deliberate
        // safety call, since USDA's top "Skittles" hit is a Skittles ENERGY
        // DRINK. The cost is that USDA's terse descriptions often fail to
        // share a token SET with a package front, so this declines more than
        // it fires; the by-UPC path is where USDA earns its place. See
        // usda-lookup.js header.
        //
        // MERGE NOTE (2026-08-11): feature/swap-suggestions independently
        // added a "Rank 3: USDA by barcode" block here, sequential with its own
        // productBrand capture off `u.brand`. That whole rank was already
        // folded into the parallel barcode Promise.all above by this perf
        // branch (see the `if (usdaResult)` block ~30 lines up) — including
        // the SAME productBrand capture, added independently on both branches
        // for the same reason. The sequential duplicate is dropped here rather
        // than kept: running it would have refetched USDA a second time on
        // every scan where the barcode pair already resolved it.
        let offNameUsed = false;
        if (!snippets && productName) {
          const [byName, usdaByName] = await Promise.all([
            lookupIngredientsByName(productName, env, scan.variant),
            lookupUsdaByName(productName, env, scan.variant),
          ]);
          let resolvedByName = byName;
          // The vision-read `variant` (flavour) has its own documented
          // fabrication history (identify.js: four live misses on ONE
          // Culture Pop can, flavours invented from the ingredients list),
          // and productNamesExactlyMatch treats it as a hard reject gate —
          // a wrong flavour read silently throws out the correct product,
          // not just fails to help. Only worth checking on a MISS with a
          // variant actually supplied; a hit means variant either agreed or
          // was never asked to disambiguate anything.
          if (!resolvedByName && scan.variant) {
            const variantResult = await findVariantCandidates(productName, scan.variant, env);
            if (variantResult?.resolved) {
              // Exactly one real candidate matched brand+name once variant
              // stopped vetoing it — recover silently, no need to ask. A
              // second lookup by OFF's own exact product_name string always
              // hits the literal-match branch of the gate (see
              // lookupIngredientsByName's own comment on that), so this
              // cannot fail the way the original variant-gated call did.
              console.log(`[off] variant_auto_corrected from="${productName}" to="${variantResult.resolved}"`);
              resolvedByName = await lookupIngredientsByName(variantResult.resolved, env);
              if (resolvedByName) productName = variantResult.resolved;
            } else if (variantResult?.candidates) {
              // 2+ real candidates — a genuine choice exists, so ask rather
              // than guess. Reuses the exact product_pick mechanism the text
              // journey already uses for brand-only ambiguity
              // (findBrandOnlyCandidates above): on reply, resolveProductPick
              // re-enters as a synthetic TEXT scan with the chosen name,
              // which resolves cleanly through the same literal-match branch
              // — no image-specific resume plumbing needed.
              const candidates = variantResult.candidates;
              const rows = candidates.map((name) => ({ id: name, title: name.slice(0, 24) }));
              const rec = serializePending({ need: 'product_pick', intent, choices: candidates });
              if (rec) {
                await sendList(
                  phone,
                  `Which one is this? "${productName}" matched more than one product. Not on the list? Type it out.`,
                  'Pick one',
                  rows,
                  env,
                  candidates.map((n) => `- ${n}`).join('\n')
                  + `\n\nNot on the list? Type it out.`
                );
                await updateUser(phone, { pending_action: rec }, env);
                console.log(`[image] variant_pick_offered name="${productName}" variant="${scan.variant}" candidates=${candidates.length}`);
                return true;
              }
            }
          }
          if (resolvedByName) {
            snippets = resolvedByName.ingredientsText;
            productNutriments = resolvedByName.nutriments || null;
            productIsLiquid = !!resolvedByName.isLiquid;
            productIsConcentrate = !!resolvedByName.isConcentrate;
            productAdditives = resolvedByName.additivesTags || null;
            productAllergensTags = resolvedByName.allergensTags || null;
            productTracesTags = resolvedByName.tracesTags || null;
            productCategories = resolvedByName.categoriesTags || null;
            productBrand = resolvedByName.brands || null;
            offNameUsed = true;
            lookupSource = 'off_name';
            console.log(`[off] name_sourced product="${resolvedByName.productName}" code=${resolvedByName.code || 'n/a'}`);
          } else if (usdaByName) {
            snippets = usdaByName.ingredientsText;
            productNutriments = usdaByName.nutriments || null;
            productIsLiquid = !!usdaByName.isLiquid;
            usdaUsed = true;
            // MERGE FIX (2026-08-11): this read `u.brand`, a variable that
            // does not exist in this scope — a leftover from
            // feature/swap-suggestions' original sequential USDA-by-name call
            // (`const u = await lookupUsdaByName(...)`), which this branch's
            // parallel Promise.all rewrite renamed to `usdaByName`. The merge
            // kept the literal line, which would have thrown a ReferenceError
            // on every USDA-by-name-resolved scan — caught by the outer
            // try/catch in handleRebuildFood, so it would have surfaced as a
            // generic "could not process that image" rather than a swap
            // silently missing its brand, but still a scan that should have
            // succeeded failing outright.
            productBrand = productBrand || usdaByName.brand || null;
            lookupSource = 'usda_name';
          }
        }

        // -- Rank 5: Brave web snippets ------------------------------------
        if (!snippets) {
          snippets = productName ? await searchProductIngredients(productName, env) : null;
          if (snippets) lookupSource = 'brave';
        }

        // -- Nothing resolved: degrade, don't dead-end ---------------------
        // The ask names what was actually established. The message this
        // replaces claimed "I can see the front of the package" for ANY
        // failure here — including, on 2026-07-26, a photo of the BACK, which
        // then told the user to go photograph the side they'd already sent.
        // Never state what the photo shows from an assumption; use scan.kind.
        if (!snippets) {
          let ask;
          if (productName && !barcodePresent) {
            // ASK FOR THE INGREDIENTS FIRST, barcode second (2026-08-14).
            //
            // This previously led with the barcode, for a documented reason
            // worth keeping visible: it is the cheaper ask ("point at the
            // barcode" versus "photograph this dense small text legibly") and
            // instrumented scans show barcodes decode reliably when the user
            // actually aims at one. That is still true, and the barcode is
            // still offered on the second line.
            //
            // What outranks it: a barcode only buys another trip through the
            // SAME lookup chain that just failed — the name gate, the variant
            // gate, and a database that may simply not carry this product. An
            // ingredients photo skips all of it and lands on branch A, which
            // this file already calls the strongest source there is: the
            // actual formulation of the actual package in their hand. When the
            // chain has already failed once, "cheaper ask" matters less than
            // "ask that cannot fail the same way twice".
            //
            // The mono-brand dead end this originally targeted still resolves
            // fine: an ingredients photo needs no name gate at all, so a
            // product that IS its brand ("Mountain Dew", "Parle-G") is answered
            // directly rather than by re-identifying it. Relaxing the gate
            // itself remains the wrong fix — two Lay's flavours differ by MILK.
            ask = `I found *${productName}* but couldn't get its ingredient list\n\nSend a photo of the *ingredients list* and I'll read it directly — or snap the *barcode* if that's easier.`;
          } else if (productName) {
            // A barcode WAS on the photo and still didn't resolve, so asking
            // for it again would send the user in a circle. The label is the
            // only remaining route — and "ingredients list" names the thing to
            // point at, where "back label" left them to work that out.
            ask = `I found *${productName}* but couldn't get its ingredient list\n\nSend a photo of the *ingredients list* on the back and I'll read it directly.`;
          } else if (scan.kind === 'ingredient_panel') {
            ask = `That's the ingredient panel, but it's too blurry for me to read\n\nTry again — hold steady, tap to focus, get more light, and fill the frame with the ingredients. Or type the product name and I'll look it up.`;
          } else if (scan.kind === 'barcode' && !scan.barcode) {
            // A1 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): a barcode was SEEN but not
            // decoded — the common cause is a symbol too small in frame
            // (measured ~200px absolute-width limit, barcode-decode.js). The fix
            // is capture, not a different lookup, so the ask names the capture
            // change. Deliberately distinct from the branch below, where the
            // barcode decoded fine and the DATABASE failed to match it —
            // opposite causes, opposite asks.
            ask = `I can see a barcode but couldn't read it\n\nMove closer so the barcode fills most of the frame and hold steady — or type the product name and I'll look it up.`;
          } else if (scan.barcode) {
            ask = `I can see a barcode but couldn't match it to a product\n\nSend a photo of the ingredients list — or type the product name instead.`;
          } else {
            ask = `I couldn't make out the product\n\nTry a closer, steadier photo of the ingredients list — or just type the product name and I'll look it up.`;
          }
          console.log(`[image] unresolved kind=${scan.kind} name="${productName || ''}" barcode=${scan.barcode || 'none'} latency=${Date.now() - t0}ms`);
          // A dead-ended scan is still a scan, and until now it wrote no row —
          // so the one number that says how often we fail the user outright was
          // invisible, and any change to this recovery copy was unmeasurable.
          // verdict='unresolved' keeps it distinct from every real outcome.
          logScanHistory(env, ctx, phone, {
            input_kind: inputKind(),
            barcode_present: barcodePresent,
            lookup_source: lookupSource,
            split_gate: splitGate,
            upc: upcUsed || scannedUpc,
            product_name: productName,
            flagged_tags: [],
            verdict: 'unresolved',
            profile_snapshot: profile.profileLabel ? [profile.profileLabel] : [],
          }, scanHistoryBase64);
          await sendMessage(phone, ask, env);
          return true;
        }

        // -- Structured extraction from the lookup text --------------------
        // Not a prose verdict call. Branch B renders through the same code
        // path as branch A, so any prose generated here was discarded anyway —
        // and asking for it cost a truncated 700-token response taking 5.0s
        // (staging, 2026-07-26). Only the ingredient list is actually needed.
        searchSnippets = snippets;

        // -- Local split, on STRUCTURED sources only (2026-08-09) -----------
        // OpenFoodFacts and USDA hand back an actual ingredient list, so the
        // item boundaries can be decided in code instead of by the model. That
        // is not a token optimisation — it removes a silent failure. Claude
        // decides how many ingredients there are today, and this call has
        // truncated under load before (identify.js: a 700-token cut-off); a
        // shortened list yields a clean verdict with no gap to notice.
        //
        // Brave is deliberately excluded. Its snippets are arbitrary web text,
        // so the splitter would produce confident nonsense out of marketing
        // copy, and Claude's real job there is judging whether the text is
        // about this product at all — a judgment a tidy numbered list hides.
        const structured = !!upcUsed || offNameUsed || usdaUsed;
        if (structured) productRawIngredientsText = snippets;
        let extractionInput = snippets;
        // Hoisted out of the block below so the extraction call can fall back
        // to it — see the structured-source rescue after the call.
        let structuredSplit = null;
        if (structured) {
          const split = splitIngredientText(snippets);
          structuredSplit = split.usable ? split : null;
          const verification = verifySplitPreservesTags(snippets, split.ingredients);
          const reason = rawLabelReason(split, verification);
          if (split.usable) {
            extractionInput = buildExtractionInput(snippets, split, reason);
            // Logged with the reason, not as a bare boolean: this line is how
            // you learn whether the splitter needs work or a label format
            // nobody has seen has started arriving.
            splitGate = reason || 'clean';
            console.log(`[split] items=${split.ingredients.length} gate=${splitGate} source=${lookupSource}`);
          } else {
            // Unreadable (empty, or a non-Latin panel). Fall through with the
            // raw text — the same path Brave takes — rather than handing the
            // verdict engine an empty ingredient list, which reads as a clean ✅.
            splitGate = 'unusable';
            console.log(`[split] unusable warnings=${split.warnings.join(',')}`);
          }
        }

        console.log(`[perf] extract_start=${Date.now() - t0}ms`);
        const extracted = await extractIngredientsFromLookup({
          productName, snippets: extractionInput, env, ctx,
        });
        console.log(`[perf] extract_done=${Date.now() - t0}ms`);

        if (extracted === null) {
          await sendMessage(phone, SCAN_FAILED_RETRY, env);
          return true;
        }

        // No reliable ingredient list in what came back. This is the common
        // outcome when OpenFoodFacts misses and Brave returns marketing copy
        // ("plant-based", "allergy-friendly") rather than an ingredient panel.
        // Asking is the only honest option — rendering a verdict from SERP
        // prose is precisely the wrong-ruling risk this product cannot take.
        // ...UNLESS the list came from a structured source and the local
        // splitter already parsed it cleanly (2026-08-10). `ingredients_found`
        // is a judgement about whether arbitrary WEB TEXT is an ingredient list
        // at all — the right question for Brave, the wrong one for a database
        // field that is an ingredient list by definition. lookupByUpc already
        // refuses a record with no ingredients_text, and splitIngredientText
        // already verified the parse preserves every tagged term, so a `false`
        // here is the cheap model vetoing two stronger signals.
        //
        // Live: barcode 0051000121141 (Swanson Chicken Broth) returned a clean
        // 9-item split from OpenFoodFacts and was answered with "couldn't get a
        // reliable ingredient list" — the data was right there.
        //
        // The model's per-item tags are lost on this path, which costs little:
        // retagAgainstWatchlist below is the tagging authority regardless, and
        // an untagged name it recognises is tagged correctly anyway.
        if (!extracted.ingredients.length && structuredSplit) {
          extracted.ingredients = structuredSplit.ingredients.map((i) => ({
            name: i.name, tag: null, confidence: null, position: i.position, bucket: i.bucket,
          }));
          console.log(`[extract] model_veto_overridden source=${lookupSource} items=${extracted.ingredients.length}`);
        }

        if (!extracted.ingredients.length) {
          console.log(`[image] branch=B no_reliable_ingredients product="${productName}" latency=${Date.now() - t0}ms`);
          // The FatSecret last-resort (2026-08-12): nothing else in the chain
          // answered, so if FatSecret's database has this exact product, its
          // allergen/vegan FLAGS are worth adding as a bonus — never a
          // replacement, see renderNoIngredientsFallback. NEVER attempted for
          // a declared allergy: FatSecret's own judgment call on a food is
          // not this app's standard, and a false "no allergens" for someone
          // who told us they're allergic is the one failure this app is
          // built to never produce. Also requires a name to search on.
          const flags = (productName && !hasConfirmedAllergy(user))
            ? await lookupFatsecretFlags(productName, env)
            : null;
          await sendMessage(phone, renderNoIngredientsFallback(productName, flags), env);
          return true;
        }

        // The extraction model may offer its own name ("as given in the lookup
        // results, if clearer than the query"). Useful when the query name was
        // weak — but NOT when a barcode already answered, because the text it
        // reads that name out of is the ingredients text, and this is the third
        // place today that produced a name lifted straight off an ingredient
        // list ("Organic Juice Blend" is the opening words of the very snippet
        // handed to this call). A barcode-exact name outranks it, same rule as
        // the two lookups above.
        if (!upcUsed) productName = extracted.productName || productName;
        preExtractedIngredients = extracted.ingredients;
        response = '';
        console.log(`[image] branch=B ingredients=${extracted.ingredients.length} source=${upcUsed ? 'upc' : offNameUsed ? 'off_name' : 'brave'} latency=${Date.now() - t0}ms`);
      }
    } catch (err) {
      console.log('Image processing error:', err.message);
      await sendMessage(phone, 'I could not process that image. Please try a clearer photo or type out the ingredients list.', env);
      return true;
    }

  } else {
    // -- Labeled ingredient-list paste, TEXT only, NO Claude call (build
    // step 15) --------------------------------------------------------------
    // Someone typing/pasting "Ingredients: sugar, salt, wheat flour..." gets
    // the exact same in-code splitter a real product label goes through
    // (splitIngredientText) — tagged and run through the real verdict engine
    // directly, zero model calls. Gated on LEADING_LABEL, the SAME pattern
    // the splitter itself strips (exported for this reason), so this only
    // fires on an explicitly-labeled list, never on an ordinary sentence
    // that happens to contain commas. An unlabeled bare list
    // ("sugar, salt, gelatin", no header) is a known, accepted gap — see
    // docs/INGREDIENT_ENGINE_SPEC.md "Text ingredient-list extraction".
    let labeledListDone = false;
    if (LEADING_LABEL.test(text)) {
      const split = splitIngredientText(text);
      if (split.usable) {
        // toTaggableEntries, not an inline map: this branch used to build its
        // own list from split.ingredients and silently dropped split.advisory,
        // so "May contain peanuts" never reached the tagger and a declared
        // peanut allergy got a clean ✅ (live, 3/3, 2026-09-14 —
        // docs/SPEC_BUG_FIXES_2026-09-14.md §2). Nothing downstream needed
        // fixing: retagAgainstWatchlist already resolves that sentence to
        // `peanut` and evaluateVerdict already returns not_safe for it.
        //
        // The other paths never had the bug — lookup and Brave go through
        // buildExtractionInput (which appends the advisory under its own
        // heading), and the photo path carries advisories inside the
        // ingredients array because identify.js's SCAN_TOOL asks for them
        // there. This makes the paste path behave like both.
        preExtractedIngredients = toTaggableEntries(split);
        searchSnippets = text;
        response = '';
        labeledListDone = true;
        console.log(`[text] labeled_list items=${split.ingredients.length} advisory=${(split.advisory || []).length} latency=${Date.now() - t0}ms`);
      } else {
        console.log(`[text] labeled_list_unusable warnings=${split.warnings.join(',')}`);
      }
    }

    // -- Known-PRODUCT fast path, TEXT only ("can I eat Oreo?") --------------
    // Mirrors branch B's by-name OFF/USDA lookup + structured extraction
    // (above), so a bare product-NAME question gets the same real ingredient
    // list a photo scan would get, instead of Claude answering "can I eat
    // Oreo?" from its own training-data memory of the product — unverified,
    // possibly stale, possibly wrong, and exactly the failure mode this
    // engine rebuild exists to get away from. Same conservative gate as the
    // known-INGREDIENT dictionary fast path just above: only a short,
    // single-question message. A long or multi-clause message is more likely
    // a real compound question than a bare product name, so it's left to
    // fall through to normal Claude routing, unchanged.
    //
    // On any miss or failure here (no OFF/USDA match, no ingredients text,
    // extraction failure) this falls straight through to the existing
    // claudeMessages/prose path below — never a dead end of its own.
    const trimmedText = text.trim();
    // Step 14 (2026-08-19): widened from ≤50 chars/≤1 '?' — longer and
    // multi-part product questions ("is oreo or hide and seek cookies
    // vegan?") are still worth ONE real lookup before the label-ask; the
    // exact-match gate inside lookupIngredientsByName keeps a widened gate
    // from misfiring on a compound sentence.
    const looksBareProduct = trimmedText.length <= 80 && (trimmedText.match(/\?/g) || []).length <= 2;
    // B20 (2026-09-17) — a BARE product name is a valid query, and until now it
    // was the one thing the app asked for and then refused.
    //
    // Five refusal messages end with "or type the product name and I'll look it
    // up". Typing one returned "I can only check ingredients from a real
    // label". Measured: classify.js only fills `food_text` when the message has
    // a question shape — "is Lotus Biscoff vegan" gives "Lotus Biscoff", while
    // a plain "Lotus Biscoff", "Vosges" or "365 granola" gives null — so this
    // gate never opened and the lookup never ran. 7 real product names refused,
    // 3/3 in the exact states that offer it.
    //
    // Widened HERE rather than in classify.js on purpose. classify is the one
    // routing chokepoint (CLAUDE.md), and teaching it to read a bare word as a
    // product would put it in competition with city names, fast names and
    // greetings. This gate is already downstream of all that: anything reaching
    // it has been routed to food and has no label to read, which is exactly the
    // dead end where a name lookup is the right last try. A miss costs one
    // lookup and falls through to the same refusal as before.
    //
    // TIGHTENED the same day, after a live regression: with only a
    // length/"?" check, **"No, I'm done"** was sent to the product lookup and
    // came back with a picker of "Milk lactose free / Soya drink / organic oat
    // drink". A stray conversational line is not a product name. So the text
    // must actually LOOK like one: at most six words, no comma, no apostrophe,
    // and not a yes/no phrase. Real names pass ("Bonne Maman Four Fruits
    // Preserve", "Lotus Biscoff", "365 granola"); conversation does not.
    const looksLikeAName = trimmedText.length >= 3
      && !trimmedText.includes('?')
      && !trimmedText.includes(',')
      && !/['’]/.test(trimmedText)
      && trimmedText.split(/\s+/).length <= 6
      && /[a-z]/i.test(trimmedText)
      && !LEADING_LABEL.test(trimmedText)
      && classifyYesNo(trimmedText) === null;
    const bareNameQuery = (!intent.params.food_text && looksLikeAName) ? trimmedText : null;
    // B40 (2026-09-17) — a PRONOUN is not a product name.
    //
    // Live: right after a scan the app says "Send a photo of the ingredients
    // list ... and I'll confirm." The user typed the obvious follow-up, "is
    // this vegan?", and the word **this** was sent to the product search,
    // which came back with "This is super superfood", "This isn't pork
    // sausages" and "This isn't bacon rashers" — real products whose names
    // happen to start with the word.
    //
    // Refusing the lookup drops the message onto the label ask, which is the
    // same thing the app just requested, so the conversation stays coherent
    // instead of turning into a menu of unrelated food. Resolving "this"
    // against the held photo would be better still and is a bigger change —
    // noted on the row rather than half-built here.
    const rawQuery = intent.params.food_text || bareNameQuery;
    const lookupQuery = isPronounQuery(rawQuery) ? null : rawQuery;
    let productLookupDone = false;
    if (!labeledListDone && looksBareProduct && lookupQuery) {
      const queryName = lookupQuery.trim();
      productLookupAttempted = true;
      try {
        const [byName, usdaByName] = await Promise.all([
          lookupIngredientsByName(queryName, env),
          lookupUsdaByName(queryName, env),
        ]);
        const hit = byName || usdaByName;
        if (hit && hit.ingredientsText) {
          // Shared hit wiring (applyProductLookupHit, defined with the other
          // TEXT helpers above) — the same split/extract/retag both this
          // fast path and the post-tagging retry use, so they can't drift.
          if (await applyProductLookupHit({ hit, byName, usdaByName, queryName })) {
            productLookupDone = true;
          }
        } else {
          console.log(`[text] product_lookup_miss name="${queryName}"`);
          // The miss may be a bare brand name ("Oreo") rather than "OFF has
          // nothing" — productNamesExactlyMatch refuses to guess between
          // several real, distinct products sharing that brand. Ask which
          // one, rather than falling to Claude's unverified training-data
          // memory of the brand. Never fires for a genuine no-data miss
          // (findBrandOnlyCandidates returns null unless it found 2+ real
          // distinct products).
          const candidates = await findBrandOnlyCandidates(queryName, env);
          if (candidates && await offerProductPick(queryName, candidates)) {
            return true;
          }
        }
      } catch (err) {
        console.log(`[text] product_lookup_error name="${queryName}" err=${err.message}`);
      }
    }
    if (!labeledListDone && !productLookupDone) {
      claudeMessages = [...buildHistoryMessages(user), { role: 'user', content: text }];
    }
  }

  // -- Claude call for TEXT messages only ------------------------------------
  // Both image branches now set response to '' — their verdicts are computed in
  // code from structured extraction, so neither reaches this. `undefined`, not
  // falsy: a `!response` test would re-introduce the call this change removes.
  if (response === undefined) {
    console.log(`[perf] claude_start=${Date.now() - t0}ms`);
    response = await callClaude(claudeMessages, system, env, 250, ctx);
    console.log(`[perf] claude_done=${Date.now() - t0}ms`);
  }

  // API failure — stop here. No verdict correction, no history write. An
  // image scan gets the guided-retry copy (there's a photo to re-shoot and a
  // typed-name fallback); a pure text question gets the plain apology, since
  // neither of those next actions applies to it.
  if (response === null) {
    await sendMessage(phone, messageType === 'image' ? SCAN_FAILED_RETRY : CLAUDE_UNAVAILABLE, env);
    return true;
  }

  // -- Structured ingredient tagging (P1-20) ---------------------------------
  // On label scans Claude appends PRODUCT_NAME then INGREDIENTS_JSON after
  // its prose. PRODUCT_NAME MUST be parsed/stripped first — it's not part of
  // the JSON array, and leaving it in would either leak into the user-visible
  // reply or (if left before INGREDIENTS_JSON) get swallowed into that
  // block's own "capture to end of string" match and break JSON.parse.
  // Branch B already set productName from its own PRODUCT: reply; this only
  // fills it in for branch A, which never asked for a product name before
  // item 4 (in-session running scan list) needed one to display.
  // Both blocks must never leak, and their brackets/digits must not confuse
  // the numbered-menu / ends-with-"?" heuristics below. A missing or
  // malformed block is a no-op: prose passes through exactly as today.
  const { productName: parsedProductName, stripped: nameStrippedResponse } = parseProductNameLine(response);
  productName = productName || parsedProductName;
  const { ingredients: parsedIngredients, stripped: strippedResponse } = parseIngredientsJson(nameStrippedResponse);
  // Branch A supplies ingredients from the structured extraction and produces
  // no prose to parse. Everything else still parses the INGREDIENTS_JSON block.
  // Both arrive in the same shape, so retagAgainstWatchlist is unchanged and
  // the watchlist remains the tagging authority either way.
  let taggedIngredients = retagAgainstWatchlist(preExtractedIngredients || parsedIngredients);
  response = strippedResponse;

  // -- Tagging-empty TEXT: one more lookup before the label-ask (step 14) ---
  // The pre-Claude bare-product gate above is deliberately conservative
  // (short, single-question). A message that skipped it AND came back with
  // no tags is still worth ONE real OFF/USDA lookup on its food text before
  // giving up — a long sentence can still name a real product. Hit → same
  // code-computed engine. Miss → the label-ask at the bottom, never a
  // training-data guess.
  if (
    messageType === 'text' && !productLookupAttempted
    && !taggedIngredients?.length && intent.params.food_text
    // B40 — same guard as the fast path above; this site read the field
    // directly and was the one still producing the picker.
    && !isPronounQuery(intent.params.food_text)
  ) {
    const queryName = intent.params.food_text.trim();
    const [byName, usdaByName] = await Promise.all([
      lookupIngredientsByName(queryName, env),
      lookupUsdaByName(queryName, env),
    ]);
    const hit = byName || usdaByName;
    if (hit && hit.ingredientsText) {
      if (await applyProductLookupHit({ hit, byName, usdaByName, queryName })) {
        taggedIngredients = retagAgainstWatchlist(preExtractedIngredients);
        console.log(`[text] post_tagging_lookup_resolved name="${queryName}"`);
      }
    } else {
      console.log(`[text] post_tagging_lookup_miss name="${queryName}"`);
      const candidates = await findBrandOnlyCandidates(queryName, env);
      if (candidates && await offerProductPick(queryName, candidates)) {
        return true;
      }
    }
  }
  // Snapshot BEFORE the two merges below push synthetic additive entries onto
  // this same array — a single-ingredient product ("Sugar", "Ghee") must not
  // start reading as multi-ingredient just because an additive code was also
  // found in it. Used by the claims-vs-reality single-ingredient guard below.
  const labelIngredientCount = taggedIngredients ? taggedIngredients.length : 0;
  // OFF's structured additives merge in AFTER text-based tagging, and only
  // for a tag NOT already found — a soy_lecithin already caught with a real
  // ingredient name keeps that name; a bare "E621" only appears when nothing
  // in the label text matched msg on its own. Guarded on taggedIngredients
  // being non-null: retagAgainstWatchlist returns null on no input, and this
  // merge has nothing to add to a scan with no ingredients at all.
  if (taggedIngredients && productAdditives) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    const fromAdditives = tagsFromOffAdditives(productAdditives).filter((a) => !already.has(a.tag));
    if (fromAdditives.length) {
      taggedIngredients.push(...fromAdditives);
      console.log(`[additives] off_structured added=${fromAdditives.map((a) => a.tag).join(',')}`);
    }
  }
  // Class-labeled bare numbers ("Acidity Regulator (330)") from the RAW
  // text — catches what neither text-alias matching nor OFF's own
  // additives_tags reliably caught. Real find: a live Thums Up record's
  // additives_tags omitted E960 entirely even though its own ingredient text
  // said "SWEETENER (960)" — this is what closes that gap. Runs after both
  // prior passes and only adds a tag neither already found.
  if (taggedIngredients && productRawIngredientsText) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    const fromClassLabels = tagsFromClassLabeledAdditives(productRawIngredientsText).filter((a) => !already.has(a.tag));
    if (fromClassLabels.length) {
      taggedIngredients.push(...fromClassLabels);
      console.log(`[additives] class_labeled added=${fromClassLabels.map((a) => a.tag).join(',')}`);
    }
  }
  // "Contains:" declaration (INGREDIENT_ENGINE_SPEC.md build step 8a) — a
  // LEGAL statement about THIS product's packaging, the highest-confidence
  // allergen source available, higher than any tag matched off the
  // ingredient names themselves. Scoped to the structured (OFF/USDA) path
  // only, same condition that already gates the two additive merges above:
  // productRawIngredientsText is only set when `structured` is true — Brave
  // text is arbitrary web copy that might not even be for this product, so
  // it doesn't earn the same certainty a real CONTAINS line does. Runs last
  // so it never overrides a tag already found a different way.
  //
  // OFF's own allergens_tags (build step 8a follow-up) is preferred over the
  // regex when present — it's OFF's pre-structured parse of the SAME
  // declaration, no regex-formatting risk. The regex remains the fallback:
  // many contributor-entered OFF records populate ingredients_text but never
  // fill in allergens_tags, and USDA carries no equivalent field at all.
  if (taggedIngredients && productRawIngredientsText) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    const fromAllergensTags = tagsFromAllergensTags(productAllergensTags).filter((a) => !already.has(a.tag));
    if (fromAllergensTags.length) {
      taggedIngredients.push(...fromAllergensTags.map((a) => ({ ...a, conflict: false })));
      console.log(`[allergens] off_allergens_tags added=${fromAllergensTags.map((a) => a.tag).join(',')}`);
    } else {
      const declared = parseContainsStatement(productRawIngredientsText).allergens
        .filter((a) => !already.has(a.tag))
        .map((a) => ({ name: a.name, tag: a.tag, confidence: 1, source: 'dictionary', conflict: false }));
      if (declared.length) {
        taggedIngredients.push(...declared);
        console.log(`[allergens] contains_statement added=${declared.map((a) => a.tag).join(',')}`);
      }
    }
  }
  // OFF's own "may contain" list (traces_tags, 2026-09-24). On many OFF
  // records the precaution is entered ONLY here, never in ingredients_text,
  // so a barcode or name lookup used to drop it entirely — a missed
  // "may contain peanuts" for a strict peanut user. Precaution tags only
  // (cross_contamination:*), so it follows the user's "may contain" setting
  // exactly like a printed line. Deduped against tags already held.
  if (taggedIngredients && productTracesTags?.length) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    const fromTraces = tagsFromTracesTags(productTracesTags).filter((a) => !already.has(a.tag));
    if (fromTraces.length) {
      taggedIngredients.push(...fromTraces.map((a) => ({ ...a, conflict: false })));
      console.log(`[allergens] off_traces_tags added=${fromTraces.map((a) => a.tag).join(',')}`);
    }
  }
  // Vision-path CONTAINS line (build step 8a, vision follow-up) — same
  // parser as above, but keyed off SCAN_TOOL's own contains_statement_text
  // rather than productRawIngredientsText, since branch A (a photographed
  // label) never has raw OFF/USDA text to read from. No allergens_tags
  // equivalent exists for a photo, so this always goes straight to the
  // regex — there is no "OFF said" to prefer it over.
  if (taggedIngredients && visionContainsStatementText) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    // tagsFromContainsField handles BOTH forms this field turns out to carry —
    // the legal "Contains:" declaration it was specified for, and the
    // precautionary shared-equipment sentence the model also puts here. See
    // that function's own comment (contains-statement.js) for the live miss
    // that made the second case a safety bug rather than a tidiness one.
    const fromField = tagsFromContainsField(visionContainsStatementText)
      .filter((t) => !already.has(t.tag));
    if (fromField.length) {
      taggedIngredients.push(...fromField);
      console.log(`[allergens] vision_contains_field added=${fromField.map((t) => t.tag).join(',')}`);
    }
  }
  // The precautionary sentence, from its own SCAN_TOOL field (P1, 2026-09-14).
  // Same tagger as the contains field, and for the same reason: whichever slot
  // an advisory sentence lands in, it must produce the same tags. Exclusion
  // sentences inside it ("Amy's Kitchen does not use any peanuts...") are
  // dropped deterministically by stripExclusionClauses, inside the splitter —
  // never here, and never by the model.
  if (taggedIngredients && visionAdvisoryText) {
    const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
    const fromAdvisory = tagsFromContainsField(visionAdvisoryText)
      .filter((t) => !already.has(t.tag));
    if (fromAdvisory.length) {
      taggedIngredients.push(...fromAdvisory);
      console.log(`[allergens] vision_advisory_field added=${fromAdvisory.map((t) => t.tag).join(',')}`);
    }
  }
  if (taggedIngredients?.length) {
    const tagged = taggedIngredients.filter(t => t.tag).length;
    const conflicts = taggedIngredients.filter(t => t.conflict).length;
    console.log(`[tagging] branch=${scanBranch || 'text'} ingredients=${taggedIngredients.length} tagged=${tagged} conflicts=${conflicts}`);
  }

  // The "is this healthy?" IMAGE-case deflection (P1-29d) was removed
  // 2026-08-15 — see docs/INGREDIENT_ENGINE_SPEC.md Cleanup C1. It used to
  // force disclosure mode (evaluateVerdict(taggedIngredients, null)) on
  // every such scan regardless of the user's real profile, which meant a
  // declared allergy did not produce a ❌ on this path — only a generic
  // notable-ingredients line plus the allergy self-check. A photo with a
  // health question now falls straight through into the real verdict engine
  // below, same as any other image scan.

  // -- New verdict engine (F2 #3c, P1-20..24) --------------------------------
  // Label scans with structured tags render through the CODE path: evaluate
  // the tags against the user's effective profile, then renderVerdict. The
  // verdict is computed in code from tags, so NONE of the legacy prose
  // correction-regex below runs for this path. Jain moved onto this same path
  // in the Jain migration (Phase 3) — CATEGORIES.jain (watchlist.js) carries
  // the per-ingredient nuance that used to live in strictness.js's THRESHOLD
  // table, with ingredient_overrides customizing per user. Any scan without
  // usable tags falls through to the label-ask below (text) or the dead-end
  // returns above (image) — the legacy prose path is gone (step 14, 2026-08-19).
  //
  // build step 14 (2026-08-16): a TYPED ingredient question now qualifies
  // too, not only a photo. parseIngredientsJson/retagAgainstWatchlist
  // (further up) already ran on text all along — Claude's own prompt
  // (prompts.js USE_CASE_LABEL_SCAN) documents the prose format as the
  // FALLBACK specifically for "tagging comes back empty, or this is a
  // text-only ingredient question with no image", meaning a text question
  // that DOES get tagged was always meant to skip the prose guesswork, it
  // just had nowhere to go before this. `scanBranch` stays required for
  // image (never set outside the two image-lookup branches, so it's a
  // no-op for text either way) — the OR only widens what counts, it
  // doesn't loosen the image case.
  const useNewEngine =
    (messageType === 'image' && !!scanBranch || messageType === 'text') &&
    !!taggedIngredients?.length;
  if (useNewEngine) {
    // Verdict-consistency cache (P1-29e): identity is only knowable AFTER
    // Claude reads the label, so this can't skip the call above — what it
    // guarantees is narrower but is the literal ask: once identity is known,
    // a noisy re-extraction of the SAME product can never flip the verdict
    // the user already saw. Cache hit → reuse the stored decision verbatim;
    // miss → compute fresh and store it for the next re-scan.
    // Keyed on the PRODUCT (upc, else normalized name) — never on what this
    // particular read extracted. Measured 2026-08-24: six of nine
    // repeat-scanned products produced different tag sets across scans, so a
    // key derived from one read misses on the majority of re-scans, which is
    // the live inconsistency bug (W1). See verdict-cache.js.
    // upcUsed || scannedUpc (B22, 2026-09-17) — the same expression already
    // used for scan_history above. `upcUsed` is set ONLY when a lookup
    // resolved by barcode (branch B). Branch A deliberately keeps the barcode
    // it read off the label in `scannedUpc` instead, so the label outranks the
    // database for the VERDICT (see the comment at the scannedUpc assignment).
    // That separation is right for the verdict and was wrong for the KEY:
    // productIdentity prefers the UPC, so branch B keyed on the number and
    // branch A keyed on the NAME — one packet, one profile, two identities.
    // Measured live: the label cached not_safe and the front cached safe, and
    // the front's ✅ was then SERVED to the next scan. The cache did not merely
    // fail to prevent the flip, it cemented it.
    const cacheKey = await buildCacheKey(productName, upcUsed || scannedUpc, profile);
    // Brave is the only source that is not a label. Its verdicts are capped at
    // ❓ (see evaluateVerdict's weakSource) and are NOT cached: caching one
    // would pin a weak answer onto a product that a later barcode scan could
    // answer properly. A cache HIT from a strong source is still honoured on a
    // Brave scan, which is the right asymmetry — real label data already read
    // beats web copy read now.
    const weakSource = lookupSource === 'brave';
    // coverage.insufficient (2026-08-16) — same NOT-cached reasoning as
    // weakSource: a downgraded ❓ from a partial read shouldn't stick to a
    // product a later, fully-read scan could answer with confidence.
    const coverageInsufficient = panelIncomplete || splitGate === 'truncated_tail' || splitGate === 'fragment_hyphen';
    // A hit serves the stored verdict verbatim — that IS the consistency
    // guarantee, and it holds even though this read may have seen a different
    // set of ingredients than the stored one did.
    //
    // The single exception: this read found a DICTIONARY-sourced tag the
    // stored verdict never accounted for. Serving a stale ✅ over a
    // freshly-seen allergen is the one outcome worth breaking consistency
    // for, so that re-evaluates — on the union, so an earlier scan's
    // violation is never lost to this scan's omissions. A model-guessed tag
    // never escalates; it would let one bad read pin a wrong ❌ on the product
    // for the full TTL. See newHardTags in verdict-cache.js.
    const cached = await getCachedVerdict(env, cacheKey);
    const escalate = cached ? newHardTags(taggedIngredients, cached.ingredients).length > 0 : false;
    let evald = cached && !escalate ? cached.evald : null;
    const cacheHit = !!evald;
    // What this scan is evaluated against, and what gets stored. On an
    // escalation the stored ingredients are folded in, so a violation seen on
    // an earlier scan survives this scan's omissions. Otherwise it is just
    // this scan's list.
    const verdictIngredients = escalate
      ? mergeIngredients(taggedIngredients, cached.ingredients)
      : taggedIngredients;
    if (!evald) {
      evald = evaluateVerdict(verdictIngredients, profile, { weakSource, coverageInsufficient });
      // Every tag a claim or a lookup has vouched for. Accumulated rather
      // than replaced because the two resolvers below can each clear a
      // DIFFERENT ❓: clearing the first uncovers the second (evaluateVerdict
      // reports one deciding uncertain at a time), and passing only the
      // newest tag would drop the one already cleared and bounce the verdict
      // straight back to where it started.
      const resolvedSafe = new Set();
      // Printed free-from claims (2026-08-22, live bug — label-claims.js has
      // the full reasoning). Runs FIRST because it is free: no network call,
      // and the evidence is the label already in hand rather than a
      // crowd-sourced record. Same upgrade-only contract as the OFF lookup
      // below — `resolvedSafe` can only ever clear a ❓, never create one.
      //
      // Loops because clearing one uncertain can reveal another that the
      // same claim also covers ("Vegan" on a pack with both a mono-glyceride
      // ❓ and a natural-flavour ❓ should clear both, not just whichever
      // evaluateVerdict happened to report first). Bounded by
      // taggedIngredients.length — every pass either adds a tag to the set
      // or breaks, so it cannot spin.
      //
      // currentUncertain (not evald.uncertain directly) — DISCLOSURE mode
      // (no profile set) reports its one uncertain fact as `vegCall`, not
      // `uncertain`; reading the field directly meant this loop silently did
      // nothing for a no-profile scan (live gap, 2026-08-22: same "Vegan"
      // gummy, no diet set, still got a hedged veg call). currentUncertain
      // reads whichever shape the mode produced. "If it's vegan, it's
      // vegetarian" is exactly CLAIM_COVERS already encodes, so no separate
      // logic was needed here — only the field it was reading from.
      for (let pass = 0; pass < taggedIngredients.length; pass++) {
        const u = currentUncertain(evald);
        if (!u || resolvedSafe.has(u.tag)) break;
        if (!labelClaimClears(u.category, productName, u.name)) break;
        resolvedSafe.add(u.tag);
        evald = evaluateVerdict(verdictIngredients, profile, { resolvedSafe, weakSource, coverageInsufficient });
      }
      if (resolvedSafe.size) {
        console.log(`[label-claim] cleared=${[...resolvedSafe].join(',')} product="${productName}"`);
      }
      // Item 2, uncertainty auto-lookup: try OFF corroboration BEFORE asking
      // the user, but only when it's the deciding factor (verdict already
      // fell all the way to uncertain — a hard hit elsewhere means this
      // wouldn't change the outcome, so skip the call) and only for the one
      // axis OFF can actually speak to. Deliberately excludes: allergy-tier
      // and model-sourced hits (isUncertainOnly's other cases — OFF's
      // crowd-sourced vegan tag must never be trusted to clear an allergen
      // or a shaky model guess) and Jain/halal (not a vegan/vegetarian
      // question, OFF has nothing structured to say). Upgrade-only —
      // resolveUncertainVeganStatus can only return 'safe' or null, never a
      // new violation — see off-lookup.js.
      //
      // currentUncertain (not evald.uncertain directly) — same reason as the
      // label-claim loop above: a no-profile (disclosure mode) scan reports
      // this fact as `vegCall`, not `uncertain`, so this lookup silently
      // never ran for that path (live gap, 2026-08-22 — the printed-claim
      // fix closed the free path but not this networked one).
      const u = currentUncertain(evald);
      if (u && u.source === 'dictionary' && (u.category === 'vegetarian' || u.category === 'vegan')) {
        const resolved = await resolveUncertainVeganStatus({
          productName, upc: upcUsed, category: u.category, env,
        });
        if (resolved === 'safe') {
          // Adds to the shared set rather than replacing it — a claim-cleared
          // tag from the loop above must survive this recompute, or a product
          // that needed both resolvers would lose the first one's work.
          resolvedSafe.add(u.tag);
          evald = evaluateVerdict(verdictIngredients, profile, { resolvedSafe, weakSource, coverageInsufficient });
        }
      }
      // Carried on the verdict so the snapshot can persist it (see
      // writeWhySnapshot below) — "Explain more" recomputes evaluateVerdict
      // from the snapshot, and without this it would recompute WITHOUT the
      // resolutions and contradict the verdict the user just read. Exactly
      // the weakSource bug (2026-08-21), which this would otherwise have
      // reintroduced through a new door.
      evald.resolvedSafe = [...resolvedSafe];
      // Store the list the verdict was actually computed from, so the next
      // scan's escalation check compares against the full picture.
      if (!weakSource && !coverageInsufficient) await setCachedVerdict(env, cacheKey, evald, verdictIngredients);
    }

    // SPEC_WEAK_SOURCE_2026-08-23 §2.3 / §3.3 — a weak source found nothing
    // that hits any rule the user set. evaluateVerdict returns this sentinel
    // instead of a ✅/❓ (both resolution loops above already ran and could
    // not clear a hit into one, since there was never a hit to begin with —
    // this fires on the ORIGINAL clean read too, not only the resolved-away
    // case). Nothing downstream — claims, panel facts, swap discovery, the
    // ask machinery, the why-snapshot — is meaningful for an outcome that
    // isn't a verdict, so this exits directly: arm the two-photo combine
    // (§5) with whatever photo just produced this scan, ask for the real
    // label, log it distinctly from both a real verdict and the earlier
    // "nothing resolved at all" dead end (§8), and return.
    if (evald.mode === 'weak_source_unresolved') {
      // productName/barcode (2026-08-24, phase 2 of the identity-check spec)
      // — upcUsed||scannedUpc is the same "whichever barcode this scan
      // settled on" expression already used elsewhere in this function
      // (e.g. the resolveUncertainVeganStatus call above).
      await writePendingPhoto(env, phone, {
        base64: currentPhotoBase64, mimeType: currentPhotoMimeType,
        productName, barcode: upcUsed || scannedUpc || null,
      });
      // productName here is the plain string identifyImage/lookup already
      // resolved, NOT an OFF/USDA result object — displayProductName expects
      // the latter (result.productName/result.brands) and would silently
      // return null for a bare string, same as every other plain-string
      // product-name interpolation in this file (e.g. the branch B
      // "I found *${productName}*..." ask above).
      // Blank line before "Send a photo..." (2026-08-24, live report) — every
      // sibling "couldn't get it, here's what to do" ask in this file
      // (branch B's own asks a few hundred lines up) already separates the
      // explanation from the instruction with a blank line; this one ran
      // them together as one paragraph.
      const askMsg = `*${productName || 'This product'}*\n\n`
        + `I found the product online but no label with the ingredient list for me to read.\n\n`
        + `Send a photo of the *ingredients list* or *barcode* and I'll confirm.`;
      logScanHistory(env, ctx, phone, {
        input_kind: inputKind(),
        barcode_present: barcodePresent,
        lookup_source: lookupSource,
        split_gate: splitGate,
        upc: upcUsed || scannedUpc,
        product_name: productName,
        flagged_tags: [...new Set(taggedIngredients.map((t) => t.tag).filter(Boolean))],
        verdict: 'unresolved',
        profile_snapshot: profile.restrictions.length
          ? profile.restrictions.map((r) => r.label)
          : (profile.profileLabel ? [profile.profileLabel] : []),
      }, scanHistoryBase64);
      await sendMessage(phone, askMsg, env);
      console.log(`[weak-source] unresolved_ask product="${productName || ''}" latency=${Date.now() - t0}ms`);
      return true;
    }

    // weakSource-HIT render (§2.1/§2.2): a real violation or ambiguous
    // ingredient was found in web copy. renderVerdict/renderExplainMorePanel
    // already truncate the printed message to just the Why row + the source
    // disclosure (verdict.js), but the ASK machinery below (nextAsk, the
    // diet nudge, the swap offer) runs independently of what gets printed —
    // without this flag it would still arm buttons/CTAs for things the
    // truncated text never mentioned. §2.5: nothing else rides this message.
    const isWeakSourceHit = evald.mode === 'disclosure' ? !!evald.vegCall?.weakSource : !!evald.weakSource;
    // Same combine-arming as the unresolved exit above (§5) — the disclosure
    // asks for the real label either way, so the follow-up must combine.
    // productName/barcode (2026-08-24, phase 2 of the identity-check spec) —
    // same "whichever barcode this scan settled on" expression as the
    // weak_source_unresolved arming above.
    if (isWeakSourceHit) {
      await writePendingPhoto(env, phone, {
        base64: currentPhotoBase64, mimeType: currentPhotoMimeType,
        productName, barcode: upcUsed || scannedUpc || null,
      });
    }

    // Normalized once, reused by claims, the Btw line, and (build step 10
    // wiring) the panel-facts snapshot below — was three separate
    // normalizeOff/normalizeUsda calls on the SAME productNutriments,
    // harmless (both normalizers are pure) but pointless duplicate work,
    // and a fourth call site was about to make it worse.
    const normalizedNutriments = productNutriments
      ? (String(lookupSource).startsWith('usda') ? normalizeUsda(productNutriments) : normalizeOff(productNutriments))
      : null;

    // Claims-vs-reality (use case #2): product-level and profile-independent,
    // so computed OUTSIDE the profile-fingerprinted verdict cache — the same
    // product yields the same claims for every user. The normalizer is chosen
    // by which source resolved: USDA sends a foodNutrients array, OFF sends a
    // nutriments object. Empty for Brave (no nutriments) and for a label photo
    // with no decoded barcode or no OFF hit for it — a barcode-backed label
    // photo now carries OFF's nutriments too (2026-08-17, branch A above).
    //
    // Suppressed for a genuinely SINGLE-ingredient product (labelIngredientCount
    // === 1, exactly — 0 means no ingredient data at all, e.g. a Maggi-style
    // record with nutriments but no ingredients_text, and that claim SHOULD
    // still fire). "Sugar -> high in sugar" and "Ghee -> high in saturated
    // fat" are true and useless: the product name already says it, and
    // stating the obvious back is exactly the triviality this feature's
    // retention thesis depends on avoiding. A product with several
    // ingredients where sugar happens to dominate is a genuine finding; a
    // product that IS sugar is not.
    const productClaims = (productNutriments && labelIngredientCount !== 1)
      ? evaluateClaims(normalizedNutriments, { isLiquid: productIsLiquid, isConcentrate: productIsConcentrate })
      : [];
    if (productClaims.length) {
      console.log(`[claims] ${productClaims.map((c) => c.nutrient).join(',')} source=${lookupSource}`);
    }

    // §6: the one-line aside. Hoisted up from where it used to sit (further
    // below, computed only for rendering) so the swap pipeline immediately
    // below can gate on the SAME thing the verdict actually shows.
    //
    // build step 11 (2026-08-16): btwNutritionLine + visibleNutrient
    // (nutrition-claims.js, both deleted) replaced by panelForBtw +
    // pickBtwFact (verdict.js) — the Btw line is now the top-ranked
    // ELIGIBLE fact out of panel-facts.js's own clinical ranking, matched
    // to the verdict's ❌/❓/✅ symbol (never a green line under a red
    // verdict, never a red line under a green one — the real bug the old
    // mechanism had no way to prevent, since it had no notion of severity
    // at all).
    //
    // build step 12 (2026-08-16): the OLD blanket "compute nothing at all
    // for a single-ingredient product" gate is gone. computePanelFacts'
    // own `singleIngredient` option now does the narrower, correct version
    // of that suppression internally (drops only `basis: 'per_100g'` facts
    // — see that function's own comment for why "Sugar -> high in sugar"
    // and "Contains vanaspati, a source of trans fat" are NOT the same
    // shape of triviality on a one-ingredient product, even though the old
    // mechanism suppressed both identically because it could only ever
    // produce the first kind). A single-ingredient product CAN now win the
    // Btw slot from a real ingredient-naming fact (trans fat, a named
    // preservative) — it just never wins it from a restated nutrition
    // number.
    const panelForBtw = productNutriments
      ? computePanelFacts({
          ingredients: taggedIngredients, nutriments: normalizedNutriments, isLiquid: productIsLiquid,
          singleIngredient: labelIngredientCount === 1,
        })
      : null;
    // coverage.insufficient, panel half (2026-08-16) — "unless the fact came
    // from something actually read" (INGREDIENT_ENGINE_SPEC.md). Every
    // Btw-eligible fact is sourced from either a nutriment reading or a
    // tagged ingredient, and coverageInsufficient can mean either the
    // ingredient list or the nutrition panel was only partly captured —
    // conservative choice: suppress wholesale rather than trying to prove
    // which specific fact's source data was the incomplete part.
    const btwPick = panelForBtw && !coverageInsufficient ? pickBtwFact(panelForBtw, evald) : null;
    const btwLine = btwPick?.text || null;
    // Read by rebuild-food.js's own renderVerdict call further down —
    // see swapWorthyAside's comment in verdict.js for why a GREEN Btw line
    // must never be treated as a reason to swap.
    const btwPositive = !!btwPick?.positive;

    // The one nutrient (if any) this scan will actually show the user —
    // via the Btw line, or (unchanged) the ordinary-bar sugar+fibre
    // combination fact, which fires and is swap-scoped even when nothing
    // clears the Btw line's own higher bar. pickSwapNutrient reads
    // panelForBtw.facts directly — a structured lookup on each fact's own
    // `attribute`, replacing visibleNutrient's regex sniff of rendered
    // English. Everything downstream that talks about a nutrient — swap
    // discovery, the generic swap line — is scoped to this ONE nutrient,
    // never the raw (looser) productClaims list, so a swap can never point
    // at something silent everywhere else in the reply.
    const swapNutrient = panelForBtw ? pickSwapNutrient(panelForBtw) : null;
    const swapClaim = swapNutrient ? productClaims.find((c) => c?.nutrient === swapNutrient) || null : null;

    // -- Swap discovery (2026-08-11) ---------------------------------------
    // A named alternative, but ONLY from cache and ONLY if the real verdict
    // engine clears it for this user. A cache miss deliberately produces
    // nothing and warms in the background instead of blocking: OpenFoodFacts'
    // category search 503'd on four of five calls and took 6.2s on the one
    // that worked, which cannot sit on a path someone is waiting on. The next
    // scan in that category is the one that benefits.
    //
    // SWAP_ENABLED (2026-09-12) — the whole feature's one off switch. It is
    // checked HERE, at the single place `swapSuggestion` is produced, rather
    // than at each of the four surfaces that show a swap button, because
    // every one of those surfaces already derives from this one value:
    //
    //   - verdictButtons' own row            (verdict.js, gated on !!v.swap)
    //   - the variance ask's 3rd button      (swapButtonApplies, below)
    //   - the approved WhatsApp template     (hasSwap -> pickActionTemplate)
    //   - the typed "swap"/"yes" offer       (swapOfferActive -> swap_offer pending)
    //
    // A null suggestion is the ORDINARY path for most scans (no nutrient
    // claim, no palm-oil footnote), so switching the feature off exercises
    // code that already runs thousands of times a day — not a new branch.
    // Guarding the surfaces individually would have been four gates that can
    // drift; this is one that cannot.
    //
    // The discovery block is inside the guard on purpose: it is the only work
    // on this path that exists SOLELY for swaps. Two different costs, and
    // they are worth stating separately because a first draft of this comment
    // got it wrong in both directions:
    //   - `await readCachedCandidates(...)` below is an awaited KV round trip
    //     sitting INLINE, before the verdict is rendered or sent. Skipping it
    //     genuinely takes time off time-to-verdict on every swap-eligible
    //     scan. (Small, but real — do not describe this guard as saving "no
    //     latency".)
    //   - warmCategoryCache is fire-and-forget through ctx.waitUntil, exactly
    //     so it cannot add a millisecond to the reply. Skipping it saves
    //     background OpenFoodFacts traffic, not reply time.
    // Either way, a parked feature should not go on paying for candidates
    // nothing will ever show.
    //
    // Absence means OFF — an unset var reads as undefined, not 'true' — so
    // the feature stays dark anywhere the var was never declared.
    const swapEnabled = env.SWAP_ENABLED === 'true';

    let discoveredSwap = null;
    const swapCategory = (swapEnabled && swapClaim) ? pickSwapCategory(productCategories) : null;
    if (swapCategory) {
      const cached = await readCachedCandidates(env, swapCategory);
      if (!cached) {
        warmCategoryCache(env, ctx, swapCategory);
        console.log(`[swap] cache_miss category=${swapCategory} warming`);
      } else {
        const { nutrient, value } = swapClaim;
        const pick = chooseSaferCandidate({
          candidates: cached, nutrient, scannedValue: value, scannedUpc: upcUsed, profile,
          scannedIngredientCount: labelIngredientCount, scannedBrand: productBrand,
        });
        discoveredSwap = pick
          ? verifiedSwap(candidateLabel(pick), nutrient, value, pick[nutrient], !!profile?.hasProfile)
          : null;
        console.log(`[swap] cache_hit category=${swapCategory} n=${cached.length} picked=${pick ? pick.code : 'none'}`);
      }
    }

    // One line of what-to-look-for. Falls back to category advice, which is
    // pure and always available — see swap-suggestions.js. Scoped to
    // swapClaim (the visible nutrient only), not the full productClaims —
    // see the comment above swapNutrient.
    const swapSuggestion = swapEnabled ? suggestSwap({
      productClaims: swapClaim ? [swapClaim] : [], footnotes: evald.footnotes, upc: upcUsed, discovered: discoveredSwap,
    }) : null;
    if (swapSuggestion) console.log(`[swap] tier=${swapSuggestion.tier}`);
    // -- One-time "got allergies?" hint (profiling audit, 2026-07-24) ------
    // The lazy category-ask only catches an allergy the moment it actually
    // shows up in a scan — anyone who never happens to scan that exact
    // allergen never gets asked at all, including every EXISTING user (they
    // predate this entirely; diet_ask_sent_at being set doesn't mean they
    // were ever offered an allergy path). This is a passive nudge, not a
    // proactive send: it only rides a reply the user's own message already
    // triggered, so it can't be a bulk/outside-session broadcast. Shown at
    // most once, ever, only to a confirmed-diet user with zero confirmed
    // allergies (hasConfirmedAllergy excludes vegans/vegetarians whose
    // restriction chain now incidentally carries allergy-tier egg/dairy
    // tags — see its own comment in profiles.js). Disclosure-mode (no diet
    // yet) users are out of scope here; they're still served by
    // sendVerdictWithOptionalDietAsk above.
    // isWeakSourceHit excluded here too: the allergy nudge is a one-time
    // onboarding moment, and it shouldn't spend itself (nor mark itself
    // shown, below) on a message that already has its own single ask — the
    // source disclosure — riding it. SPEC_WEAK_SOURCE_2026-08-23 §2.5.
    const allergyHintActive = profile.hasProfile && !user.allergy_hint_shown_at && !hasConfirmedAllergy(user) && !isWeakSourceHit;
    const allergyHint = allergyHintActive
      ? 'Got allergies? Just tell me — like "peanut and sesame" — and I\'ll watch for them'
      : null;
    if (allergyHintActive) {
      ctx.waitUntil(updateUser(phone, { allergy_hint_shown_at: new Date().toISOString() }, env));
    }

    // braveHint — DELETED (2026-08-23, SPEC_WEAK_SOURCE_2026-08-23.md §3.3).
    // Used to live in this optional footer-hint slot, which loses to any
    // riding `ask` (`hint: ask ? null : ...` below) and to allergyHint — so a
    // weak-sourced ❌ with a question attached rendered with NO source
    // disclosure at all (live bug, 2026-08-22, Wally & Whiz). The disclosure
    // now lives inside the verdict body itself (verdict.js's
    // WEAK_SOURCE_DISCLOSURE, attached whenever evald.weakSource /
    // evald.vegCall.weakSource is set) — see isWeakSourceHit above — where
    // nothing can displace it.

    // -- Footer hint -------------------------------------------------------
    // Only the one-time allergy hint remains. The rotating pool
    // (footer-hints.js) and the pantry-check progress hint were both deleted
    // 2026-08-09: the rotation existed to surface "menu"/"my profile", which
    // had already been removed from it, and pantry-check had been flag-off
    // since 2026-07-26. P1-21 still holds — at most one hint per verdict.
    // A fresh number whose very first message is a photo, OR a real text
    // question, skips the full capabilities menu (worker.js) — their scan or
    // question IS the intro. A one-line identity prefix on this first answer
    // replaces it, so "who is Gut Checked" still gets answered without a second,
    // separate message ahead of the result they're actually waiting for.
    //
    // Widened from image-only to also cover text 2026-08-24 (W3,
    // docs/SPEC_UX_REMEDIATION_2026-08-24.md): worker.js started skipping the
    // menu for a text-first new user too, and without this widening that user
    // would land here with NEITHER the menu NOR any introduction at all —
    // worse than the two-message collision it replaced, not better.
    const newUserIntro = (isNewUser && (messageType === 'image' || messageType === 'text'))
      ? `Hi, I'm Gut Checked 😄 I check every ingredient against your own rules.\n\n`
      : '';
    // -- The ONE ask for this turn (2026-07-27) ----------------------------
    // Decided BEFORE the verdict renders, for two reasons: the verdict's own
    // typed 'Type "flag peanut"' CTA must stand down for whatever the buttons
    // are about to ask (askingAboutTags), and the ask now rides the verdict's
    // own message rather than following it as a second send. Previously the
    // decision happened ~140 lines below the render, so both fired: the same
    // peanut question went out twice, two seconds apart, once to type and
    // once to tap.
    //
    // Precedence (diet > variance > category, never two in one turn) now
    // lives in next-ask.js as one pure function. It used to exist only as
    // statement ORDER between three `await send...` calls, which is why no
    // test could reach the mutual exclusion the duplicate-ask bug hid in.
    //
    // Only NEW evidence counts toward flag_hits — see the persist site below.
    const incremented = !cacheHit;
    const updatedFlagHits = incremented ? incrementFlagHits(user, taggedIngredients) : (user.flag_hits || {});
    const currentScanTags = taggedIngredients.map((t) => t?.tag).filter(Boolean);

    // "and you said no egg" (§3.2, migration 023) — the first verdict a rule
    // actually catches something on, and only that one, names the rule.
    // Scoped to a single-violation ❌ (verdict.js's renderVerdict enforces the
    // same scope; passing more than one candidate here would just mean the
    // first one that qualifies wins, which never happens since there's only
    // ever one candidate in practice).
    const firstHit = (evald.verdict === 'not_safe' && evald.violations?.length === 1)
      ? takeFirstHit(user, updatedFlagHits, [evald.violations[0].ruleId])
      : { ruleId: null, fields: {} };

    // The ask ledger (ask-ledger.js) decides whether an otherwise-eligible
    // ask has already had its chances. withLegacyDeclines folds in the
    // declined_asks array every existing user still carries, so a decline
    // given before this shipped keeps suppressing its ask. The clock ticks
    // on the SAME condition as flag_hits — new evidence only — so the
    // appearance arithmetic the backoff does stays meaningful; a cache hit
    // must never let a re-scan of one packet fast-forward a backoff window.
    let ledger = loadLedger(user);
    // Always ticks — `newEvidence:false` on a cache hit advances only the
    // diet ask's clock, not the appearance clock the evidence-driven asks
    // use. See recordScan: three cache hits froze the diet re-ask entirely.
    ledger = recordScan(ledger, { newEvidence: incremented });

    // The one ask for this turn — precedence, eligibility, rendering and the
    // pending record, all decided in one pure, tested function (next-ask.js)
    // instead of the if-else chain that used to sit between the sends here.
    // isWeakSourceHit forces null (SPEC_WEAK_SOURCE_2026-08-23.md §2.5): the
    // message's one ask is already the source disclosure, and nextAsk has no
    // notion of that — without this it would still arm a flag/diet/tradition
    // question the truncated verdict text never mentioned.
    const ask = isWeakSourceHit ? null : nextAsk({
      user, profile, evald, flagHits: updatedFlagHits,
      currentScanTags, taggedIngredients, ledger, intent,
    });

    // The select-form CTA (PRD-select-form.md §10, reworked 2026-08-15) —
    // replaces the native pickers for THREE ask kinds, not just one:
    //   - 'rule_add_offer' (2+ flaggable, or an allergen + a tradition
    //     trigger) → "Flag and customize"
    //   - 'tradition_pick' / 'diet_pick' (a tradition trigger with none set
    //     yet, or no diet at all) → "Customize my diet"
    // next-ask.js stays pure (no I/O) — this is a POST-PROCESSING step that
    // only runs for the ask kinds that need a link, right before the send.
    //
    // env.SELECT_FORM_ORIGIN unset (e.g. staging before it's configured) or
    // createSession failing (a Supabase hiccup) both leave selectCta null,
    // which the send path treats identically to "not built" — the existing
    // native buttons/list go out instead, same as before this feature
    // existed. Never blocks the verdict on this.
    //
    // Hoisted up from further below (was generated right before the
    // variance_pick button-slot code) so selectCta can carry it too — the
    // template follow-up's own "Explain more" quick-reply button needs the
    // SAME id the later writeWhySnapshot call uses, or its tap resolves
    // nothing (live bug, 2026-08-20: sendTemplate never overrode the
    // quick-reply payload at all, so it always used the template's static
    // default — see whatsapp.js's sendTemplate and the fix below).
    const whyScanId = generateWhySnapshotId();

    const CTA_ASK_KINDS = new Set(['rule_add_offer', 'tradition_pick', 'diet_pick']);
    let selectCta = null;
    if (ask && CTA_ASK_KINDS.has(ask.kind) && env.SELECT_FORM_ORIGIN) {
      try {
        const model = buildSelectModel(user, { mode: 'scan', taggedIngredients });
        const token = await createSession(phone, 'scan', model, env);
        if (token) {
          const actionKind = ask.kind === 'rule_add_offer' ? 'flag' : 'diet';
          let body;
          if (actionKind === 'flag') {
            // §10.1 — the tradition clause rides the same sentence, only
            // when no tradition is set yet AND the scan's OWN label-based
            // trigger fires (both alliums + a root/rare marker) — the same
            // gate next-ask.js's own tradition_pick rung uses, so this and
            // that question can never disagree about whether a tradition is
            // "open".
            const includeTradition = traditionAskEligible(user) && scanSuggestsTradition(taggedIngredients);
            // No alreadyNamed here — the verdict's own allergen line has
            // ALWAYS stood down for rule_add_offer (verdict.js's
            // askEnumerates), so this offer is the only place these tags
            // get named. Passing evald.allergens as alreadyNamed used to
            // match next-ask.js's buildAddOffer call, but both were dropping
            // the names on every turn: live bug, 2026-08-20, "✅ Fits your
            // rules / Want me to flag these from now on?" with wheat/milk
            // never mentioned despite triggering the ask.
            body = buildFormOfferBody(ask.coversTags, { includeTradition });
          } else if (ask.kind === 'diet_pick') {
            // Empty on purpose (2026-08-22, Parth — live bug: the content
            // message ended with DIET_PICKLIST.body, "pick your diet below,
            // or just type it," immediately followed by the diet template's
            // own fixed body, "Your scan needs a diet preference from you."
            // — same thing, twice). The template already carries the ask;
            // the content message only needs the verdict now. Scoped to
            // diet_pick specifically, NOT the `else` below — tradition_pick
            // also reaches this branch today and still needs its own body
            // kept (it currently borrows the diet template's wording too,
            // a separate, not-yet-fixed mismatch — removing its body as
            // well would leave a tradition question with no explanation at
            // all under a button that already says the wrong thing).
            body = '';
          } else {
            // tradition_pick — unchanged. buildTraditionAsk's own body
            // ("This has onion, garlic...") still rides the content message.
            body = ask.body;
          }
          // hasSwap/hasExplain (2026-08-15 template rework) — both fully
          // known before any send, so picking the matching pre-approved
          // template (scan-action-templates.js) is a lookup, not a guess.
          // hasExplain mirrors EXACTLY what renderVerdict's own Btw line
          // would show (asideLine, exported from verdict.js for this one
          // caller) plus "there's a real reason on a non-safe verdict" — so
          // this can never disagree with what the verdict message itself
          // just said.
          const hasSwap = !!swapSuggestion;
          const hasExplain = !!asideLine({ btw: btwLine, footnotes: evald?.footnotes })
            || evald?.verdict !== 'safe';
          selectCta = {
            url: `https://${env.SELECT_FORM_ORIGIN}/select?token=${token}`,
            token, body, actionKind, hasSwap, hasExplain, whyScanId,
          };
        }
      } catch (err) {
        console.log(`[select-form] cta_build_error err=${err.message}`);
      }
    }

    // Whatever the ask is about, the verdict's own typed "flag X" CTA stands
    // down for it — the same question in two modalities, two seconds apart,
    // is the duplicate this field exists to prevent.
    const askingAboutTags = new Set(ask?.coversTags || []);

    // True exactly when verdict.js's "Heads up:" line should fold this ask's
    // own question into itself — decided once, in next-ask.js's
    // categoryDescriptor (ask.folded), and reused here rather than
    // recomputed, so this and the pending record's `folded` flag (read back
    // by pending-registry.js when interpreting a free-text reply) can never
    // disagree. When true, the category ask's own sentence ("I've noticed a
    // few things...") would just repeat a question the Heads-up line already
    // asked, so it's dropped from the merged send below (2026-08-12).
    // category_which_pick (2026-08-19) included too — it's the SAME
    // underlying category question, just riding the "Yes, let's pick?"
    // opener instead of the direct list; folding decides whether the
    // Heads-up line absorbed IT, not which pending shape answers it.
    const foldAskIntoHeadsUp = (ask?.kind === 'category_pick' || ask?.kind === 'category_which_pick') && !!ask.folded;

    // The "Set my diet" button (2026-07-28) — only when nothing else is
    // claiming this message's one interactive slot, and only for someone who
    // genuinely hasn't told us a diet.
    //
    // hasConfirmedDiet, NOT profile.hasProfile: a user who flagged a peanut
    // allergy HAS a profile and still has no diet — and the typed CTA this
    // replaces was keyed on profileLabel, so that exact user has been getting
    // no diet affordance at all, on any surface. They are the population this
    // button is for.
    //
    // opening:false — this is an affordance on a message already being sent,
    // not an unprompted interruption, so the global cooldown doesn't apply.
    // Retirement and backoff still do: someone who has twice said "not now"
    // stops seeing it, and falls back to the typed footer line.
    const dietStillOpen = !hasConfirmedDiet(user)
      && canAsk(ledger, DIET_ASK_KEY, dietClock(ledger), { opening: false });
    // !isWeakSourceHit (§2.5): `ask` is already forced null on this path, and
    // without the extra guard `!ask` alone would let the diet button fill
    // the slot the source disclosure is supposed to occupy alone.
    const offerDietButton = !isWeakSourceHit && !ask && dietStillOpen;

    // The reason to tap it (diet-counterfactual.js). Only computed when the
    // button is actually going out — it is the button's justification, not a
    // standalone remark, and a nudge with nothing to tap would be a dead end.
    //
    // Silent on most labels by design: it speaks only when an offered diet
    // would have caught something this user's own rules did not. It names the
    // INGREDIENT, never a diet or a tradition — see the module header for why
    // that line is the whole design and not a wording preference.
    const dietNudge = offerDietButton ? dietGapLine(taggedIngredients, profile) : null;

    // The swap offer competes for the same one-CTA-per-message slot as `ask`
    // and the diet button (2026-08-11): it went from a plain informational
    // line to something that itself asks for a reply ("Reply *swap*"), so it
    // has to stand down exactly when they do, for the same reason
    // askingAboutTags already does.
    const swapOfferActive = !isWeakSourceHit && !!swapSuggestion && !ask && !offerDietButton;

    // btwLine (§6, the one-line aside) is now computed earlier, alongside
    // productClaims — see the comment there for why (the swap pipeline needs
    // it too, to know which nutrient it's allowed to talk about).

    // Generated HERE, before either place that needs it (the variance ask's
    // button slot right below, and verdictButtons' own row further down) —
    // both must reference the SAME id as the writeWhySnapshot call at the
    // bottom of this function, so the button always points at the row it's
    // actually attached to. See why-snapshot.js's header for why this is
    // per-scan now, not a single shared `why:<phone>` key. (Generated
    // further up now — see the comment there — but the id itself, and every
    // use of it below, is unchanged.)

    // Explain more + Find a swap can both ride the variance ask's spare
    // button slots (2026-08-14) — but only when each is actually
    // APPLICABLE, using the SAME gates the ordinary verdict buttons use,
    // never unconditionally.
    //
    // Explain is safe to just append: "why" is a GLOBAL keyword
    // (commands.js), resolved in worker.js BEFORE any pending is even
    // consulted (handleCommand runs ahead of resolvePending
    // (PROFILE_ASK_NEEDS)) — the tap works no matter what pending_action is
    // armed underneath it. verdictButtons already pushes it unconditionally
    // in the normal (non-riding) case, so "applicable" for Explain is simply
    // "always" — no gate needed here either.
    //
    // Swap needs real plumbing: its tap sends the literal text "swap",
    // answerable ONLY through a pending carrying the actual computed
    // suggestion (not cheap to recompute from a bare keyword). pending_action
    // is one column, already holding this variance_pick's own tag, so the
    // pending next-ask.js built (pure, no knowledge of swap data) is
    // re-serialized here with the suggestion folded in — same swapButtonApplies
    // gate the ordinary verdict button uses (verdict.js), so this never shows
    // when an ordinary ✅/❌ on the same data wouldn't have offered one either.
    // Per product decision: tapping Swap DROPS the variance question
    // (pending-registry.js's resolveVariancePick) rather than leaving it open
    // — treated the same as ignoring it, so it still returns on a later scan
    // through the normal schedule.
    if (ask?.kind === 'variance_pick') {
      if (swapButtonApplies({ ...evald, btw: btwLine, btwPositive, swapNutrient, swap: swapSuggestion })) {
        const rec = serializePending({ need: 'variance_pick', intent, tag: ask.key, swap: swapSuggestion });
        if (rec) {
          ask.pending = rec;
          ask.buttons = [...ask.buttons, BUTTON.swap];
        }
      }
      ask.buttons = [...ask.buttons, explainButton(whyScanId)];
    }

    // Same fix, extended to the other two-button asks (2026-08-19 — live
    // report: a folded category ask ["Peanut allergy" / "None"] sent with
    // no Explain more at all, on a ❌-adjacent disclosure scan). Both
    // `rule_add_offer` (buildAddOffer's "Pick them"/"Not right now") and
    // the 2-row `category_pick` shape (buildCategoryAsk's main option/
    // "None") always carry exactly 2 buttons, so there is always a free
    // 3rd slot — same room `variance_pick` already uses above. Explain
    // needs no gate here either, same reasoning as the comment above: it
    // is a global keyword, resolved before any pending is consulted.
    //
    // `tradition_pick` joined this list 2026-08-19: it used to always fill
    // all 3 WhatsApp button slots with Jain/Swaminarayan/Neither, leaving no
    // room — reworked to a 2-step flow instead (tradition-ask.js's
    // TRADITION_YES), so the opening question is down to 2 real buttons
    // (Yes, one of these / Neither) with the same free 3rd slot as the
    // others. The "Which one?" follow-up (buildTraditionWhichAsk) does NOT
    // get Explain — it's sent from pending-registry.js as a reply to a tap,
    // never riding a verdict, so there's nothing for it to explain.
    //
    // `category_which_pick` joined this list 2026-08-19, same reasoning as
    // tradition_pick: a multi-row `category_pick` (buildCategoryAsk returns
    // `buttons: null` for 3+ rows) used to go straight out as a WhatsApp
    // LIST message with no button row at all, so there was no slot for
    // Explain more — a list and buttons can't share one message (WhatsApp
    // constraint, not a design choice; confirmed against the actual
    // `sendList` request shape). Reworked to the SAME "Yes, let's pick?"
    // opener shape as tradition_pick — next-ask.js's categoryDescriptor now
    // returns kind 'category_which_pick' with a real `buttons` array for
    // this case, so it needs no different handling here beyond being
    // included in this check; `ask.buttons` stays the right truthy test.
    //
    // `diet_pick` deliberately still NOT here — it already gets Explain
    // more through a different, EXISTING mechanism: the select-form
    // template system (scan-action-templates.js's `scan_action_diet_explain`
    // etc.), which — unlike a plain interactive message — can mix a URL
    // button with quick-reply buttons in one approved template. Adding
    // diet_pick to this block would build a second, redundant path for a
    // gap that's already closed elsewhere.
    //
    // Safe even when `selectCta` (the template two-message flow) ends up
    // used instead: `ask.buttons` still backs `sendActionFollowUp`'s
    // `nativeFallback` if the template send itself fails, so this also
    // closes that same gap on the fallback path, not just the plain one.
    if ((ask?.kind === 'rule_add_offer' || ask?.kind === 'category_pick' || ask?.kind === 'tradition_pick'
      || ask?.kind === 'category_which_pick') && ask.buttons) {
      // whyScanId, not writtenWhyScanId — same pre-generated id variance_pick
      // uses above; writeWhySnapshot hasn't run yet at this point in the
      // function. The later reconciliation (after that write resolves)
      // already does a generic id-match replace across `ask.buttons`, so it
      // corrects THIS button too on a failed write, not just variance_pick's.
      ask.buttons = [...ask.buttons, explainButton(whyScanId)];
    }

    const verdictMsg = newUserIntro + renderVerdict({
      ...evald, productName, claims: productClaims, btw: btwLine, btwPositive, swapNutrient,
      swap: swapOfferActive ? swapSuggestion : null,
      askRiding: !!ask, firstHitRuleId: firstHit.ruleId,
      // No footer hint when an ask is riding this same message
      // (2026-07-27, live): the hint landed BETWEEN the verdict body and
      // the question, so the message read as three unrelated endings
      // stacked up. One message, one call to action — and the ask is
      // always the more useful of the two. braveHint (the OLD, easily-
      // dropped version of this exact rule) is gone — allergyHint is
      // already forced null above whenever isWeakSourceHit, so this stays
      // correct with one fewer thing to keep in sync.
      hint: ask ? null : allergyHint,
      // Derived from the ask itself now, rather than a parallel re-statement
      // of the same gate: the footer's "change my diet" CTA stands down
      // exactly when the real picklist is riding this message, and there is
      // only one place that decides that.
      //
      // The add loop's picker lists every flaggable tag on the label, which
      // is a superset of the allergy-tier "I also found" block — so that
      // block stands down rather than showing a shorter, contradicting list.
      askEnumerates: ask?.kind === 'rule_add_offer',
      askingAboutTags,
      combineAskWithHeadsUp: foldAskIntoHeadsUp,
      // Allergy categories this user has already ANSWERED on — a select-form
      // box they saw and left empty, or an ask they said no to. The "🚩
      // _Allergy_:" row drops those, because it is a question and they have
      // answered it (allergen-relevance.js). Cross-contamination advisories
      // are never dropped, and "explain more" still lists everything.
      settledAllergenCats: settledCategories(user),
    });

    // The KV `log:image:*` blob was DELETED here (perf review 2026-08-11). It
    // wrote productName, branch, every tagged ingredient, the verdict and the
    // full rendered message to KV for 30 days on EVERY scan — duplicating
    // facts the logScanHistory call further down already writes to Supabase.
    // The Supabase row is the one that migration 022's queries actually read;
    // the KV copy was unindexed, unqueryable, and only ever inspected by hand.
    // One fewer KV write per scan, and one fewer place a schema change has to
    // be mirrored.
    //
    // The "why" snapshot below is NOT the same thing and stays: it is read
    // back by the "why"/"details" command, so it is load-bearing rather than
    // diagnostic.
    //
    // "why" snapshot (P1-25): the profile used for THIS verdict, so a later
    // "why"/"details" explains what was shown, not a fresh verdict against a
    // profile the user may have since changed. Guarded against out-of-order
    // writes — see writeWhySnapshot above.
    // claims/btw ride along too (2026-08-14) — without them, "why"/"Explain
    // more" could only ever answer the SAFETY question (why flagged or not);
    // the nutrition section of renderWhyExplanation (teaspoons, day's-salt,
    // fiber) gates on evald.btw being present, and it never was, because this
    // snapshot never carried it. Same numbers already computed above for
    // THIS scan's own verdict — not recomputed, so "why" can never show a
    // different sugar/fiber reading than the scan the person is asking about.
    //
    // AWAITED (2026-08-15), not ctx.waitUntil — same reasoning as the fast
    // path above. This one is more likely to lose the race than that one:
    // this send often carries an interactive button ("Explain more") that a
    // user can tap within a second, and until this write actually lands,
    // "why" answers from whatever snapshot predates THIS scan — silently, no
    // error, and it can disagree with the verdict just shown (live bug: a
    // peanut cross-contamination ❌ was followed by "why" saying "fits your
    // rules"). The write is small and best-effort internally (try/catch,
    // never throws), so awaiting it costs one round trip, not a new failure
    // mode.
    //
    // Moving off KV to a per-scan Supabase row (2026-08-17) closes the
    // OTHER failure this same await could never reach: Cloudflare KV's own
    // ~60s-minimum edge cache meant a tap could still read a stale value
    // from a location that hadn't seen this write yet, no matter how well
    // the write itself was sequenced — a genuinely different bug from the
    // ordering race this await was built for, caught live the same day
    // (a tap 8 seconds after a fresh scan showed a DIFFERENT product's
    // verdict). See why-snapshot.js's header and whyScanId, generated
    // earlier in this function specifically so the button attached to THIS
    // send and the row this write creates always agree.
    // nutriments/isLiquid ride along too (build step 10 wiring, 2026-08-16)
    // — computePanelFacts needs the SAME normalized nutriments this scan's
    // own claims/Btw line already used, not a recomputation, for the same
    // "why can never show a different reading than the scan being asked
    // about" reason claims/btw were added here in the first place.
    //
    // singleIngredient (build step 12) — same reasoning: "why" has to
    // suppress the same nutrition-threshold facts THIS scan's own Btw line
    // did, not re-derive the count from taggedIngredients.length at read
    // time, which by then already includes any OFF-additive/CONTAINS-
    // declaration entries merged in above and would undercount as "not
    // single-ingredient" on a product that genuinely is.
    const writtenWhyScanId = await writeWhySnapshot(env, phone, t0, {
      productName, taggedIngredients, claims: productClaims, btw: btwLine,
      nutriments: normalizedNutriments, isLiquid: productIsLiquid,
      singleIngredient: labelIngredientCount === 1,
      // weakSource — live bug, 2026-08-21: this scan's own verdict was
      // downgraded to ❓ by evaluateVerdict's weakSource option (a Brave
      // web lookup, not the actual label), but nothing carried that flag
      // into the snapshot, so a later "Explain more" tap recomputed
      // evaluateVerdict with NO opts at all and got a fresh, undowngraded
      // ✅ — disagreeing with the verdict message the user just read
      // ("⚠️ Your call" up top, "✅ nothing here breaks any rule" in
      // Explain more, same scan). Must match exactly what THIS verdict was
      // actually computed with, same discipline as coverageInsufficient
      // right below.
      weakSource,
      // resolvedSafe (2026-08-22) — the tags a printed label claim or an OFF
      // corroboration vouched for on THIS scan. Same reasoning as weakSource
      // directly above, and the same bug if it's missing: "Explain more"
      // recomputes evaluateVerdict from this snapshot, so without the list it
      // recomputes with nothing resolved and shows the ❓ the verdict message
      // had already cleared. An array, not a Set — this is JSON.
      resolvedSafe: evald.resolvedSafe || [],
      // coverage.insufficient, panel half — "why" must suppress the same
      // sections/Btw line THIS scan's own verdict did, not re-derive it
      // later from data that's since moved on.
      coverageInsufficient,
      profile: { hasProfile: profile.hasProfile, profileLabel: profile.profileLabel, restrictions: profile.restrictions, overrides: profile.overrides },
    // whyScanId passed through explicitly (generated above, before the
    // variance-ask button slot that also needed it) — must match the id on
    // whichever "Explain more" button this turn actually sent.
    }, whyScanId);

    // Live bug (2026-08-19): writeWhySnapshot's own return value used to be
    // discarded here, so a failed write (null) still left whyScanId — the
    // pre-generated id, baked into ask.buttons at the variance-ask block
    // above, well before this write ran — wired into the button that went
    // out. why-snapshot.js's own header documents the intended contract:
    // "callers must treat null the same as 'no button available this turn'
    // ... falls back to the bare, phone-scoped 'why' id" — but nothing
    // actually exercised that fallback, since the button was already built.
    // verdictRow below is built AFTER this write (no reorder needed there —
    // it already reads whyScanId fresh), but ask.buttons was built earlier
    // and needs the same correction applied after the fact.
    if (!writtenWhyScanId && ask?.buttons) {
      ask.buttons = ask.buttons.map((b) => (b.id === `why:${whyScanId}` ? BUTTON.explain : b));
    }
    // Same correction for the template follow-up's Explain more button —
    // selectCta was built earlier with the pre-generated id; a failed write
    // means that id points at a row that was never saved.
    if (selectCta) selectCta.whyScanId = writtenWhyScanId || null;

    // Merges whichever ask won onto this same send (2026-07-27) — one
    // notification, not two. Still the first send of the turn (P1-28: the
    // verdict is always the first thing sent this turn).
    //
    // The pending is written BEFORE the send so a fast tap can't land on a
    // user with no armed pending. Only the ask's own fields ride this write;
    // flag_hits and ask_state are settled in the tail below, which runs on
    // every path including the no-ask one.
    if (ask) {
      await updateUser(phone, { pending_action: ask.pending, ...ask.fields }, env);
    } else if (swapOfferActive) {
      // Same "write before send" discipline as the ask above — a fast "yes"
      // must not land on a user with nothing armed. No conflict with `ask`'s
      // write: swapOfferActive is only ever true when `ask` is falsy.
      const swapPending = serializePending({
        need: 'swap_offer', intent: { journey: 'food', params: {} }, swap: swapSuggestion,
      });
      if (swapPending) await updateUser(phone, { pending_action: swapPending }, env);
    }
    // The nudge sits with the button, under the verdict — one message, one
    // call to action, the reason immediately above the thing that acts on it.
    const bodyToSend = dietNudge ? `${verdictMsg}\n\n${dietNudge}` : verdictMsg;
    // §3.7. `flagPendingArmed` is deliberately NOT set: `Yes, avoid it` needs
    // a rule_add_offer pending to resolve against, and nothing arms one here.
    // verdictButtons enforces that coupling rather than trusting it.
    const verdictRow = verdictButtons({
      ...evald, btw: btwLine, btwPositive, swapNutrient, swap: swapOfferActive ? swapSuggestion : null, askRiding: !!ask,
      // The CONFIRMED id (null on a failed write), not the pre-generated
      // whyScanId — this call already runs after writeWhySnapshot resolves,
      // so no reorder was needed here; explainButton(null) falls back to
      // the bare 'why' id on its own.
      whyScanId: writtenWhyScanId,
    });
    const askFiredThisTurn = await sendVerdictWithAsk({
      phone, verdictMsg: bodyToSend, ask, env, offerDietButton, buttons: verdictRow,
      foldAskIntoHeadsUp, selectCta,
      // A clean ✅ pass, with a profile actually checked against — the one
      // case §3.7's furniture rule is for. Disclosure mode (no profile) is
      // deliberately NOT included (spec: "a good reason to tap Explain more
      // before you've told the app anything, which is exactly when you most
      // want one"), and a bare `mode==='verdict'` check without the `safe`
      // half would wrongly cover ❌/❓ too.
      isCleanPass: evald.mode === 'verdict' && evald.verdict === 'safe',
    });
    if (askFiredThisTurn) {
      ledger = recordShown(ledger, ask.key, ask.appearances);
      logAsk(env, ctx, phone, ask.kind, 'shown');
    }
    console.log(`[perf] sent=${Date.now() - t0}ms TOTAL engine=new input=${messageType} verdict=${evald.verdict || evald.vegCall?.verdict} cache=${cacheHit ? 'hit' : 'miss'}`);


    // scan_history (P1-26) — one row per scan. Deferred, never blocks the reply.
    logScanHistory(env, ctx, phone, {
      input_kind: inputKind(),
      barcode_present: barcodePresent,
      lookup_source: lookupSource,
      split_gate: splitGate,
      upc: upcUsed || scannedUpc,
      product_name: productName,
      flagged_tags: [...new Set(taggedIngredients.map((t) => t.tag).filter(Boolean))],
      verdict: evald.mode === 'disclosure' ? 'disclosure_only' : evald.verdict,
      profile_snapshot: profile.restrictions.length
        ? profile.restrictions.map((r) => r.label)
        : (profile.profileLabel ? [profile.profileLabel] : []),
    }, scanHistoryBase64);

    // History write (deferred) so "what did I just scan?" resolves. verdictMsg
    // is footer-free here on purpose — history never sees the forward line.
    // A typed question (build step 14) records what the user actually typed,
    // same as the prose path below already does for text — not the
    // photo-only bracketed placeholder, which would misdescribe this turn.
    const historyQuestion = messageType === 'text'
      ? text
      : `[sent a photo${productName ? ` of ${productName}` : ' of a food label'}]`;
    ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, verdictMsg), env));

    // Persist the scan-level counters. flag_hits only when it actually
    // changed (a cache hit is a re-scan of a product already seen, and
    // counting it again would let ONE product cross a multi-hit threshold by
    // itself). ask_state ALWAYS, because recordScan advanced its clock on
    // this scan even when no ask fired — that clock is what every backoff
    // window is measured in, so dropping it would freeze every pending
    // backoff indefinitely.
    //
    // This replaces the two separate variance/category send blocks that used
    // to live here (2026-07-27). Both are now decided by next-ask.js and sent
    // merged onto the verdict above, so what's left is bookkeeping — the ask
    // precedence they encoded moved into one pure function that a test can
    // actually reach.
    // TWO writes, not one: updateUser PATCHes every field it's given in a
    // single request, so bundling these would let a missing ask_state column
    // fail the flag_hits update too — and flag_hits is what every ask
    // threshold counts. Both are deferred; neither blocks the reply.
    if (incremented) ctx.waitUntil(updateUser(phone, { flag_hits: updatedFlagHits }, env));
    // The ledger save is deferred on most turns — but NOT on a turn where an
    // ask was just shown. The "shown" record is what arms the 0/3/8 backoff,
    // and it matters THIS turn (ask-ledger.js's own contract: "the caller
    // decides whether to await (an ask being SHOWN, where the record matters
    // this turn)"). A deferred write dies with the invocation when a scan
    // exceeds the CPU ceiling (outcome=exceededCpu aborts waitUntil tasks),
    // and a lost shown-record means the NEXT scan believes it has never asked
    // — the user is asked the same question every scan, forever. The message
    // is already sent by now (sendVerdictWithAsk above), so awaiting this one
    // PATCH adds no perceived latency; it guarantees the backoff survives a
    // later CPU death. Recorded live 2026-08-20: 3 identical flag-offers on 3
    // consecutive scans of the same product.
    if (askFiredThisTurn) {
      await saveLedger(updateUser, phone, ledger, env);
    } else {
      ctx.waitUntil(saveLedger(updateUser, phone, ledger, env));
    }
    // Consume the first-hit baseline this same scan just spent (§3.2) — a
    // separate write, same reasoning as flag_hits above: bundling it with a
    // PATCH naming a column absent on this environment would fail the whole
    // update. Only fires when takeFirstHit actually found something to delete.
    if (firstHit.ruleId) ctx.waitUntil(updateUser(phone, firstHit.fields, env));


    return true;
  }

  // -- Legacy strictness machinery DELETED (2026-07-27) ------------------
  // What used to sit here: a MULTILEVEL marker check, an `if
  // (!user.overlay_strictness)` block running stripLeadingFalseVerdict and a
  // strictness-preamble stripper, and an unconditional stripLevelMenu call.
  // All of it corrected prose that referenced strict/moderate/flexible.
  //
  // Neither Jain nor BAPS has had a strictness level since those migrations,
  // nothing writes overlay_strictness anymore (the one remaining reference
  // sets it to null on reset), and prompts.js now instructs Claude twice,
  // explicitly, to NEVER use those words or emit the marker. So every one of
  // these correction paths was chasing output the model can no longer
  // produce.

  // -- Tagging-empty TEXT: the honest label-ask (step 14, 2026-08-19) ------
  // The entire legacy prose-correction block (verdict guards, the "Wait —"
  // self-correction stripper, the tithi-claim guards) is DELETED. It existed
  // to patch Claude's free-form prose answers; those answers no longer exist
  // anywhere: images never reach this line (every image outcome returns
  // above) and a text message that reaches here has no label, no resolvable
  // product, and no tagged ingredients. The only honest reply is to ask for
  // the real label — never a training-data guess.
  console.log(`[perf] sent=${Date.now() - t0}ms TOTAL`);
  // B29 — an avoidance STATEMENT that produced no rule is told so, rather than
  // being handed a message about photographing labels.
  const fallbackMsg = looksLikeAvoidanceStatement(text) ? COULD_NOT_PLACE_RULE : ASK_FOR_LABEL;
  await sendMessage(phone, fallbackMsg, env);


  // -- History (deferred) ----------------------------------------------------
  // Every image outcome (branch A/B/C, an unresolved dead end, or a processing
  // error) returns before this line — see the useNewEngine block above and its
  // own early returns. This code is reachable for TEXT only, so the raw typed
  // message is always what belongs in history here; no photo placeholder
  // needed (that case is handled by useNewEngine's own history write above).
  ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, text, fallbackMsg), env));

  return true;
}
