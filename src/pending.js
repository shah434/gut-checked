// IN PLAIN ENGLISH: the bot's memory of "I'm waiting for an answer."
// When the bot asks "which city?", this remembers so your NEXT message is
// read as the answer, not a fresh question. Returns nothing if data is corrupt.
// ============================================
// pending.js — the ONE validated pending record (v3.1)
// ============================================
// Replaces the three colliding flags (pending_tithi_city_ask,
// pending_strictness_ask, pending_city_choices) with a single validated
// record stored in one Supabase column: users.pending_action (text/JSON).
//
// When a journey can't proceed because a field is missing, we store the
// STRUCTURED intent we already classified (never the raw message), ask for
// the missing field, and on the user's reply we resolve the field and
// dispatch the stored intent directly. No message replay, no re-classify,
// no suppression flag.
//
// SHAPE (what gets stored):
//   {
//     need:    'city' | 'city_pick',
//     intent:  <the structured intent object from classify()>,
//     choices?: [ place, ... ]   // present ONLY when need === 'city_pick'
//   }
//
// HARD RULE (spec point 3): the record is VALIDATED on read. A corrupt or
// unrecognized value resets to null instead of crashing mid-flow. This is
// the whole reason the record exists — to kill the "unvalidated string"
// risk that produced the recurring bug class.
// ============================================

// The journeys classify() can emit. Kept in sync with classify.js (frozen).
const ALLOWED_JOURNEYS = new Set([
  'food', 'tithi', 'sunset', 'restaurant', 'pachkhan',
  'greeting', 'account', 'offtopic', 'city_update', 'profile_update',
]);

// The fields a journey can be waiting on. Not imported from
// pending-registry.js's REGISTERED_NEEDS (would be circular — that module
// imports serializePending from here) — but several of these needs
// (delete_confirm, reset_confirm, rule_remove_pick,
// diet_pick, category_pick, variance_pick) are exactly REGISTERED_NEEDS,
// and their actual
// resolution logic lives there, not scattered inline. If you add a new
// need with a real handler, register it there too.
// (remove_confirm removed 2026-07-26 — allergy-tier unflagging no longer
// gets an extra Yes/Cancel step; picking it from a removal list IS the
// confirmation now.)
const ALLOWED_NEEDS = new Set(['city', 'city_pick', 'fast_pick', 'tithi_followup', 'tithi_food_followup', 'food_followup', 'upvas_pick', 'delete_confirm', 'reminder_confirm', 'diet_pick', 'category_pick', 'category_which_pick', 'variance_pick', 'reset_confirm', 'rule_remove_pick', 'diet_switch_confirm', 'rule_remove_more', 'rule_clear_confirm', 'rule_add_offer', 'rule_add_pick', 'tradition_pick', 'tradition_which_pick', 'swap_offer', 'product_pick', 'advisory_pick']);
// ── Serialize ───────────────────────────────────────────────────────────────
// Build the JSON string to store in users.pending_action.
// Returns null if the input is structurally invalid — callers should treat a
// null return as "don't set a pending record" rather than storing garbage.
export function serializePending({ need, intent, choices, reminder, categoryId, tag, text, auto, swap, folded, addedAllergies }) {
  if (!ALLOWED_NEEDS.has(need)) {
    console.log(`[pending] refuse_serialize bad_need=${need}`);
    return null;
  }
  if (!isValidIntent(intent)) {
    console.log(`[pending] refuse_serialize bad_intent`);
    return null;
  }
  if (need === 'city_pick') {
    if (!Array.isArray(choices) || choices.length === 0) {
      console.log(`[pending] refuse_serialize city_pick_without_choices`);
      return null;
    }
  }
  if (need === 'reminder_confirm' && !isValidReminder(reminder)) {
    console.log(`[pending] refuse_serialize reminder_confirm_without_reminder`);
    return null;
  }
  if (need === 'category_pick' && !isValidCategoryPick({ categoryId, choices })) {
    console.log(`[pending] refuse_serialize category_pick_invalid`);
    return null;
  }
  // category_which_pick (2026-08-19) — the "Yes, let's pick?" opener in
  // front of a 3+-row category list (buildCategoryOpenAsk's caller in
  // next-ask.js). Only needs the category id — the actual row choices
  // aren't offered yet at this step, they're built fresh from categoryId
  // once "yes" is tapped, same as the direct category_pick path already did.
  if (need === 'category_which_pick' && (typeof categoryId !== 'string' || !categoryId)) {
    console.log(`[pending] refuse_serialize category_which_pick_without_categoryId`);
    return null;
  }
  if (need === 'variance_pick' && (typeof tag !== 'string' || !tag)) {
    console.log(`[pending] refuse_serialize variance_pick_without_tag`);
    return null;
  }
  // swap (2026-08-14) — OPTIONAL on variance_pick, unlike swap_offer's own
  // required one. Most variance asks have no swap to offer at all (the
  // ingredient deciding the verdict isn't always a nutrition claim), and the
  // ask must still arm without one. When present, it must still be a real
  // swap — the same isValidSwap check swap_offer uses, so a malformed value
  // can't sit in the column looking valid and fail silently on reply.
  if (need === 'variance_pick' && swap !== undefined && swap !== null && !isValidSwap(swap)) {
    console.log(`[pending] refuse_serialize variance_pick_invalid_swap`);
    return null;
  }
  if (need === 'rule_remove_pick' && !isValidTagChoices(choices)) {
    console.log(`[pending] refuse_serialize rule_remove_pick_invalid`);
    return null;
  }
  if (need === 'rule_clear_confirm' && !isValidTagChoices(choices)) {
    console.log(`[pending] refuse_serialize rule_clear_confirm_invalid`);
    return null;
  }
  // The ADD loop (rule-add.js). Both carry the tags THIS scan offered, so the
  // reply resolves against the list the user actually saw rather than a
  // recomputed one — same discipline as rule_remove_pick/category_pick.
  if ((need === 'rule_add_offer' || need === 'rule_add_pick') && !isValidTagChoices(choices)) {
    console.log(`[pending] refuse_serialize ${need}_invalid`);
    return null;
  }
  // diet_switch_confirm (2026-07-25) — holds the ORIGINAL free-text message
  // ("im vegetarian") so a "Yes" confirmation can just re-run it through the
  // same resolveDietPickFreeText parser that would have applied it directly,
  // had the user not already had a different diet confirmed.
  if (need === 'diet_switch_confirm' && (typeof text !== 'string' || !text)) {
    console.log(`[pending] refuse_serialize diet_switch_confirm_without_text`);
    return null;
  }
  // swap_offer (2026-08-11) — holds the already-computed swap (see
  // swap-suggestions.js) so the follow-up "yes" sends the EXACT line the user
  // was offered, rather than recomputing it against data that may have
  // changed (cache warmed, profile edited) between the offer and the reply.
  if (need === 'swap_offer' && !isValidSwap(swap)) {
    console.log(`[pending] refuse_serialize swap_offer_without_swap`);
    return null;
  }
  // product_pick (2026-08-16) — a bare brand name ("Oreo") matched several
  // real, distinct products with no way to tell which one was meant.
  // `choices` holds the exact product names OFF returned, so the reply
  // resolves against what the user actually saw, same discipline as
  // rule_remove_pick/category_pick above.
  if (need === 'product_pick' && !isValidTagChoices(choices)) {
    console.log(`[pending] refuse_serialize product_pick_invalid`);
    return null;
  }
  // advisory_pick (2026-09-24, docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md) — the
  // "may contain" question. `choices` are the category rule ids it asked
  // about, so the answer applies to exactly the allergies the user saw named.
  if (need === 'advisory_pick' && !isValidAdvisoryChoices(choices)) {
    console.log(`[pending] refuse_serialize advisory_pick_invalid`);
    return null;
  }

  const record = { need, intent, created_at: Date.now() };
  if (need === 'city_pick') record.choices = choices;
  if (need === 'product_pick') record.choices = choices;
  if (need === 'reminder_confirm') record.reminder = reminder;
  if (need === 'swap_offer') record.swap = swap;
  if (need === 'category_pick') {
    record.categoryId = categoryId;
    record.choices = choices;
    // Marks that THIS ask's own question ("want me to start checking labels
    // against that automatically?") was folded into the verdict's "Heads
    // up:" line rather than sent as its own sentence (verdict.js,
    // 2026-08-12) — so a later free-text reply gets interpreted against the
    // question the user actually saw, not the standalone wording
    // buildCategoryAsk would otherwise reconstruct (pending-registry.js).
    if (folded) record.folded = true;
  }
  if (need === 'category_which_pick') {
    record.categoryId = categoryId;
    if (folded) record.folded = true;
  }
  if (need === 'variance_pick') {
    record.tag = tag;
    if (swap !== undefined && swap !== null) record.swap = swap;
  }
  if (need === 'rule_remove_pick') record.choices = choices;
  if (need === 'rule_clear_confirm') record.choices = choices;
  if (need === 'rule_add_offer' || need === 'rule_add_pick') record.choices = choices;
  // The allergies flagged so far in this add loop, so ONE "may contain"
  // question can cover them all when the loop ends. Optional; a malformed
  // value is dropped rather than refusing the whole picker.
  if (need === 'rule_add_pick') {
    const added = cleanAddedAllergies(addedAllergies);
    if (added.length) record.added_allergies = added;
  }
  if (need === 'advisory_pick') record.choices = choices;
  // Marks the picker the app offered UNPROMPTED (the removal loop) as opposed
  // to one the user opened. Only affects how long it stays live — see TTL_MS.
  if (need === 'rule_remove_pick' && auto) record.auto = true;
  if (need === 'diet_switch_confirm') record.text = text;

  try {
    return JSON.stringify(record);
  } catch (err) {
    console.log(`[pending] serialize_error err=${err.message}`);
    return null;
  }
}

// ── Deserialize (validate-on-read) ───────────────────────────────────────────
// Parse and VALIDATE the stored value. On ANY failure, return null so the
// caller treats the message as a fresh classify() instead of resuming into a
// broken state. Never throws.
//
//   readPending(storedValue) -> { need, intent, choices? } | null
export function readPending(storedValue) {
  if (storedValue == null || storedValue === '') return null;

  let parsed;
  try {
    parsed = typeof storedValue === 'string' ? JSON.parse(storedValue) : storedValue;
  } catch {
    console.log(`[pending] event=corrupt reason=unparseable`);
    return null;
  }

  if (!parsed || typeof parsed !== 'object') {
    console.log(`[pending] event=corrupt reason=not_object`);
    return null;
  }
  if (!ALLOWED_NEEDS.has(parsed.need)) {
    console.log(`[pending] event=corrupt reason=bad_need need=${parsed.need}`);
    return null;
  }
  if (!isValidIntent(parsed.intent)) {
    console.log(`[pending] event=corrupt reason=bad_intent`);
    return null;
  }
  if (parsed.need === 'city_pick') {
    if (!Array.isArray(parsed.choices) || parsed.choices.length === 0) {
      console.log(`[pending] event=corrupt reason=city_pick_without_choices`);
      return null;
    }
  }
  if (parsed.need === 'reminder_confirm' && !isValidReminder(parsed.reminder)) {
    console.log(`[pending] event=corrupt reason=reminder_confirm_without_reminder`);
    return null;
  }
  if (parsed.need === 'category_pick' && !isValidCategoryPick({ categoryId: parsed.categoryId, choices: parsed.choices })) {
    console.log(`[pending] event=corrupt reason=category_pick_invalid`);
    return null;
  }
  if (parsed.need === 'category_which_pick' && (typeof parsed.categoryId !== 'string' || !parsed.categoryId)) {
    console.log(`[pending] event=corrupt reason=category_which_pick_without_categoryId`);
    return null;
  }
  if (parsed.need === 'variance_pick' && (typeof parsed.tag !== 'string' || !parsed.tag)) {
    console.log(`[pending] event=corrupt reason=variance_pick_without_tag`);
    return null;
  }
  if (parsed.need === 'variance_pick' && parsed.swap !== undefined && !isValidSwap(parsed.swap)) {
    console.log(`[pending] event=corrupt reason=variance_pick_invalid_swap`);
    return null;
  }
  if (parsed.need === 'product_pick' && !isValidTagChoices(parsed.choices)) {
    console.log(`[pending] event=corrupt reason=product_pick_invalid`);
    return null;
  }
  if ((parsed.need === 'rule_add_offer' || parsed.need === 'rule_add_pick')
      && !isValidTagChoices(parsed.choices)) {
    console.log(`[pending] event=corrupt reason=${parsed.need}_invalid`);
    return null;
  }
  if (parsed.need === 'rule_remove_pick' && !isValidTagChoices(parsed.choices)) {
    console.log(`[pending] event=corrupt reason=rule_remove_pick_invalid`);
    return null;
  }
  if (parsed.need === 'rule_clear_confirm' && !isValidTagChoices(parsed.choices)) {
    console.log(`[pending] event=corrupt reason=rule_clear_confirm_invalid`);
    return null;
  }
  if (parsed.need === 'diet_switch_confirm' && (typeof parsed.text !== 'string' || !parsed.text)) {
    console.log(`[pending] event=corrupt reason=diet_switch_confirm_without_text`);
    return null;
  }
  if (parsed.need === 'swap_offer' && !isValidSwap(parsed.swap)) {
    console.log(`[pending] event=corrupt reason=swap_offer_without_swap`);
    return null;
  }
  if (parsed.need === 'advisory_pick' && !isValidAdvisoryChoices(parsed.choices)) {
    console.log(`[pending] event=corrupt reason=advisory_pick_invalid`);
    return null;
  }

  const clean = { need: parsed.need, intent: parsed.intent };
  if (parsed.need === 'city_pick') clean.choices = parsed.choices;
  if (parsed.need === 'reminder_confirm') clean.reminder = parsed.reminder;
  if (parsed.need === 'swap_offer') clean.swap = parsed.swap;
  if (parsed.need === 'category_pick') {
    clean.categoryId = parsed.categoryId;
    clean.choices = parsed.choices;
    if (parsed.folded === true) clean.folded = true;
  }
  if (parsed.need === 'category_which_pick') {
    clean.categoryId = parsed.categoryId;
    if (parsed.folded === true) clean.folded = true;
  }
  if (parsed.need === 'variance_pick') {
    clean.tag = parsed.tag;
    if (parsed.swap !== undefined) clean.swap = parsed.swap;
  }
  if (parsed.need === 'product_pick') clean.choices = parsed.choices;
  if (parsed.need === 'rule_remove_pick') clean.choices = parsed.choices;
  if (parsed.need === 'rule_add_offer' || parsed.need === 'rule_add_pick') clean.choices = parsed.choices;
  if (parsed.need === 'rule_add_pick') {
    const added = cleanAddedAllergies(parsed.added_allergies);
    if (added.length) clean.added_allergies = added;
  }
  if (parsed.need === 'advisory_pick') clean.choices = parsed.choices;
  if (parsed.need === 'rule_clear_confirm') clean.choices = parsed.choices;
  if (parsed.need === 'rule_remove_pick' && parsed.auto === true) clean.auto = true;
  if (parsed.need === 'diet_switch_confirm') clean.text = parsed.text;

  // Expire stale records so ghost pending can't intercept unrelated messages.
  const TTL_MS = {
    delete_confirm:      10 * 60 * 1000,        // 10 min — high stakes
    fast_pick:           30 * 60 * 1000,         // 30 min
    upvas_pick:          30 * 60 * 1000,
    tithi_followup:      30 * 60 * 1000,
    tithi_food_followup: 30 * 60 * 1000,
    food_followup:       30 * 60 * 1000,
    reminder_confirm:    30 * 60 * 1000,         // 30 min — a "yes" must be prompt
    swap_offer:          30 * 60 * 1000,         // 30 min — same convention as reminder_confirm
    diet_pick:           24 * 60 * 60 * 1000,     // 24h — matches the WhatsApp session window
    category_pick:       24 * 60 * 60 * 1000,     // 24h — same convention as diet_pick
    // The "Yes, let's pick?" opener (2026-08-19) — a direct continuation of
    // a tap, same convention as tradition_which_pick.
    category_which_pick: 30 * 60 * 1000,          // 30 min
    variance_pick:       24 * 60 * 60 * 1000,     // 24h — same convention as diet_pick/category_pick
    reset_confirm:       10 * 60 * 1000,          // 10 min — high stakes, mirrors delete_confirm
    rule_remove_pick:    30 * 60 * 1000,           // 30 min — a settings-browse session
    diet_switch_confirm: 10 * 60 * 1000,           // 10 min — a "yes" must be prompt, mirrors reset_confirm
    rule_remove_more: 10 * 60 * 1000,             // 10 min — a "yes/no" nudge, same convention as the other confirms
    // The ADD loop. The OFFER is unprompted — it rides a scan the user
    // didn't ask a question about — so it expires fast, same reasoning as the
    // removal loop's `auto` picker: silence is the intended way to decline,
    // and a stale unprompted pending must not sit there outranking real
    // messages. The PICKER is one the user opened by tapping "Pick them", so
    // it gets a browse-length window like every other picker.
    rule_add_offer:      5 * 60 * 1000,           // 5 min
    rule_add_pick:      30 * 60 * 1000,           // 30 min
    // Asked once per user, ever. 24h matches diet_pick/category_pick's
    // WhatsApp-session convention — it is the same kind of question.
    tradition_pick:     24 * 60 * 60 * 1000,      // 24h
    // The "which one?" follow-up (2026-08-19) — a direct continuation of a
    // tap the user just made, not a fresh browsing session. Shorter than
    // tradition_pick itself, but still forgiving (matches rule_add_pick's
    // "opened a picker" convention) — someone can genuinely get pulled away
    // between the two taps.
    tradition_which_pick: 30 * 60 * 1000,         // 30 min
    rule_clear_confirm: 10 * 60 * 1000,           // 10 min — high stakes (bulk), mirrors delete_confirm/reset_confirm
    // B52 (2026-09-17): was 7 days — by far the longest in this table, where
    // every confirmation is 10-30 min and even the 24h ones match a WhatsApp
    // session. An unanswered "which city?" is not a week-long commitment, and
    // while it was armed it refused every pasted label. 30 min matches the
    // other "one specific just-asked question" pendings (food_followup,
    // rule_remove_pick). city_pick keeps its 7 days deliberately — see
    // CLAUDE.md on pickers armed before the de-numbering change.
    city:                30 * 60 * 1000,
    city_pick:           7 * 24 * 60 * 60 * 1000,
    // Tied to one specific just-asked question, not a long-lived browsing
    // session — same 30-min window as rule_remove_pick/food_followup.
    product_pick:        30 * 60 * 1000,
    // The "may contain" question — asked right after the user set up an
    // allergy, same kind of question as category_pick, same 24h. Silence
    // keeps the strict default, so letting it lapse costs nothing.
    advisory_pick:       24 * 60 * 60 * 1000,
  };
  // The UNPROMPTED picker (the removal loop's "here's what's left" offer)
  // expires far sooner than one the user opened. Silence is the intended way
  // to end that loop — but a pending sitting armed for half an hour after the
  // user walked away is a live tripwire, not a quiet exit: it resolves ahead
  // of every other handler (EARLY_NEEDS), so anything that happened to match
  // a rule name landed on it instead of being answered normally.
  const AUTO_PICKER_TTL_MS = 5 * 60 * 1000;
  const ttl = clean.need === 'rule_remove_pick' && clean.auto
    ? AUTO_PICKER_TTL_MS
    : TTL_MS[clean.need];
  if (ttl && parsed.created_at && (Date.now() - parsed.created_at) > ttl) {
    console.log(`[pending] event=expired need=${clean.need} age_ms=${Date.now() - parsed.created_at}`);
    return null;
  }

  return clean;
}

// ── Intent validation ────────────────────────────────────────────────────────
// The minimum a stored intent must satisfy to be safely dispatched on resume.
// Deliberately shallow: journey must be a known value and params must be an
// object. We do NOT deep-validate params here — classify() owns that, and an
// over-strict check would reject valid intents as classify() grows.
function isValidIntent(intent) {
  if (!intent || typeof intent !== 'object') return false;
  if (!ALLOWED_JOURNEYS.has(intent.journey)) return false;
  if (intent.params != null && typeof intent.params !== 'object') return false;
  return true;
}

// A category_pick record must carry the category id it's asking about and
// the exact row labels offered (choices) — the reply handler resolves the
// user's numbered tap against THESE labels, not a freshly recomputed list,
// so a mid-flight watchlist.js change can't shift what a stale pending
// record thinks was offered.
function isValidCategoryPick({ categoryId, choices }) {
  if (typeof categoryId !== 'string' || !categoryId) return false;
  if (!Array.isArray(choices) || choices.length === 0) return false;
  return choices.every((c) => typeof c === 'string' && c);
}

// A flat list of tag ids in row order (no categoryId, unlike a category
// picker's choices).
function isValidTagChoices(choices) {
  if (!Array.isArray(choices) || choices.length === 0) return false;
  return choices.every((c) => typeof c === 'string' && c);
}

// Category rule ids only ('category:peanut'): the "may contain" setting is
// per allergy CATEGORY, never a bare tag.
function isValidAdvisoryChoices(choices) {
  return isValidTagChoices(choices) && choices.every((c) => c.startsWith('category:') && c.length > 9);
}

const MAX_ADDED_ALLERGIES = 16;
function cleanAddedAllergies(value) {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((c) => typeof c === 'string' && c.startsWith('category:') && c.length > 9);
  return [...new Set(ids)].slice(0, MAX_ADDED_ALLERGIES);
}

// A reminder offer stashed for the user to confirm with "yes". Shallow check:
// the cron sends these fields verbatim, so they must be present and the right
// primitive types — but we don't re-derive the times here (that's the
// scheduler's job, already done before serialize).
const REMINDER_TYPES = new Set(['sunset', 'sunrise', 'tithi']);
function isValidReminder(r) {
  if (!r || typeof r !== 'object') return false;
  if (!REMINDER_TYPES.has(r.type)) return false;
  if (typeof r.send_at !== 'string' || Number.isNaN(Date.parse(r.send_at))) return false;
  // sun_time is required for sunset/sunrise but null for tithi
  if (r.type !== 'tithi') {
    if (typeof r.sun_time !== 'string' || Number.isNaN(Date.parse(r.sun_time))) return false;
  }
  if (typeof r.display !== 'string' || !r.display) return false;
  if (typeof r.city !== 'string' || !r.city) return false;
  return true;
}

// A swap object stashed for the user to ask for with "yes"/"swap". Shape
// comes straight from suggestSwap() — see swap-suggestions.js.
const SWAP_TIERS = new Set(['generic', 'seed', 'verified']);
function isValidSwap(s) {
  if (!s || typeof s !== 'object') return false;
  if (typeof s.text !== 'string' || !s.text) return false;
  if (!SWAP_TIERS.has(s.tier)) return false;
  return true;
}
