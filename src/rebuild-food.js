// Handles food questions (text) and label/product image scans.
// This is the default journey — everything that isn't claimed by another handler.

import { formatEventsForClaude } from './calendar.js';
import { callClaude, CLAUDE_UNAVAILABLE } from './claude.js';
import { sendMessage, sendList, sendButtons } from './whatsapp.js';
import { updateUser } from './database.js';
import { buildSystemPrompt, buildHistoryMessages, buildHistoryUpdate, stripTags, stripLevelMenu, stripLeadingFalseVerdict } from './utils.js';
import { searchProductIngredients } from './search.js';
import { validateUpcChecksum, productNamesRoughlyMatch, lookupByUpc, lookupIngredientsByName, resolveUncertainVeganStatus } from './off-lookup.js';
import { serializePending } from './pending.js';
import { DIET_PICKLIST, getCapabilitiesMenu, getWelcomeMessage } from './onboarding.js';
import { incrementFlagHits, findTriggeredCategory, buildCategoryAsk } from './category-ask.js';
import { findVariancePointToAsk, buildVarianceAsk } from './variance-ask.js';
import { effectiveRestrictions, hasConfirmedAllergy } from './profiles.js';
import { INGREDIENTS_JSON_INSTRUCTION, PREPARED_FOOD_INSTRUCTION } from './prompts.js';
import { parseIngredientsJson, parseProductNameLine, retagAgainstWatchlist } from './ingredient-tagging.js';
import { findTagByExactAlias } from './watchlist.js';
import { evaluateVerdict } from './verdict-eval.js';
import { renderVerdict, renderPreparedFoodVerdict } from './verdict.js';
import { logScanHistory } from './scan-history.js';
import { getLifetimeScanCount } from './kitchen-report.js';
import { nextPantryHint, buildPantryCompletionText } from './pantry-check.js';
import { nextFooterHint } from './footer-hints.js';
import { logAsk } from './ask-events.js';
import { buildCacheKey, getCachedVerdict, setCachedVerdict } from './verdict-cache.js';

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
  `Couldn't read that one clearly 🙏🏾\n\nTry a sharper photo of the *ingredients list* — or just type the product name and I'll look it up instead.`;

// "Is this healthy?" deflection (P1-29d): the nutrition-panel engine is CUT
// from the product, permanently, not deferred (BUSINESS_PLAN §3). Matched
// against typed text or an image caption — never against Claude's own prose,
// so the deflection is always scripted, never improvised by the model.
const RE_HEALTH_QUESTION = /\b(?:is (?:this|it) (?:healthy|nutritious|unhealthy|good for (?:me|you|my )?health)|how healthy (?:is|are)|healthy or (?:not|unhealthy))\b/i;
const HEALTH_DEFLECTION_LINE = 'I check ingredients, not nutrition.';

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
async function maybeSendFirstScanDietAsk({ phone, user, intent, env, ctx, isDisclosure }) {
  if (!isDisclosure || user.diet_ask_sent_at) return false;
  const rec = serializePending({ need: 'diet_pick', intent });
  if (!rec) return false;
  await updateUser(phone, { pending_action: rec, diet_ask_sent_at: new Date().toISOString() }, env);
  await sendList(phone, DIET_PICKLIST.body, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, DIET_PICKLIST.fallbackText);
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
  if (!isDisclosure || user.diet_ask_sent_at) {
    await sendMessage(phone, verdictMsg, env);
    return false;
  }

  const listBody = `${verdictMsg}\n\n${DIET_PICKLIST.body}\n\nOr just type it — like "vegetarian, allergic to peanuts and sesame"`;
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
  logAsk(env, ctx, phone, 'diet_pick', 'shown');
  return true;
}

export async function handleRebuildFood(phone, text, user, intent, env, context) {
  const { messageType, imagePromise, calendarEvents, t0, ctx, isNewUser } = context;

  // -- Calendar data ---------------------------------------------------------
  // Only Jain users need it, and only when the query touches fasting/tithi/today.
  // Pure ingredient or label checks don't need upcoming events — skipping saves
  // tokens in the dynamic prompt block (the only block that isn't prompt-cached).
  // Always include calendar for Jain users — even plain food questions need
  // today's tithi status so Claude doesn't hallucinate yesterday's fast from history.
  const needsCalendar = user.religious_overlay === 'jain';
  const calendarData = needsCalendar
    ? formatEventsForClaude(calendarEvents, user.timezone, 3)
    : '';

  const m = calendarData.match(/TODAY_IS_TITHI:\s*true[\s\S]*?TODAY_TITHI_NAME:\s*(.+)/i);
  const tithiFact = m ? `Today is ${m[1].trim()} 🙏🏾\n\n` : '';

  const profile = effectiveRestrictions(user);

  // -- "Is this healthy?" deflection, TEXT-only (P1-29d) ---------------------
  // No image means nothing to disclose from — skip Claude entirely (cheapest,
  // and guarantees the reply is scripted, never improvised) and redirect to
  // scanning. The image case is handled further down, after tagging, so it
  // can disclose real notable ingredients instead of just redirecting.
  if (messageType !== 'image' && RE_HEALTH_QUESTION.test(text)) {
    await sendMessage(
      phone,
      `${HEALTH_DEFLECTION_LINE} Send me a photo of the label and I'll tell you what's flagged 🙏🏾`,
      env
    );
    return true;
  }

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
      const verdictMsg = renderVerdict({ ...evald, productName: null, hint: 'Reply "why" for details' });
      await sendMessage(phone, verdictMsg, env);

      ctx.waitUntil((async () => {
        try {
          await env.KV.put(`why:${phone}`, JSON.stringify({
            productName: null, taggedIngredients,
            profile: { hasProfile: profile.hasProfile, profileLabel: profile.profileLabel, restrictions: profile.restrictions, overrides: profile.overrides },
          }), { expirationTtl: 86400 });
        } catch {}
      })());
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
  // Shared by every scan_history write below — 'barcode' when the UPC
  // fast-path resolved this scan, else the existing branch-based kind.
  const inputKind = () => (upcUsed ? 'barcode' : (scanBranch === 'B' ? 'product_front' : 'label_photo'));
  let response; // set here for image branch A; set after the block for B and text

  // Built once and reused across all paths. Branch B reassigns after search
  // results are available; text path uses this directly.
  let system = buildSystemPrompt(user, calendarData, '', null);

  if (messageType === 'image') {
    try {
      const { base64, mimeType } = await imagePromise;
      console.log(`[perf] image_ready=${Date.now() - t0}ms`);

      // Single Claude call: identify whether the ingredient list is visible AND
      // analyse it if so. Branch A (label visible) returns the full verdict here,
      // eliminating the separate identification round-trip. Branch B (product
      // front) returns "PRODUCT: <name>" and we fall through to a Brave search
      // followed by a second Claude call with the text-only search snippets.
      const identifyPrompt = (text
        ? `${text}\n\nIMPORTANT: If the full ingredient list is NOT visible in this image, your ENTIRE reply must be exactly this format and nothing else:\nPRODUCT: [full product name and brand]\nBARCODE: [the barcode digits, ONLY if clearly legible in the photo — omit this line entirely otherwise, never guess digits]\nDo NOT explain. Do NOT ask questions. Do NOT say anything else.`
        : `If the full ingredient list is visible in this image, scan it and assess each ingredient for my diet.\n\nIMPORTANT: If only the product front is visible (no ingredient list), your ENTIRE reply must be exactly:\nPRODUCT: [full product name and brand]\nBARCODE: [the barcode digits, ONLY if clearly legible in the photo — omit this line entirely otherwise, never guess digits]\nNothing else — no explanation, no questions, just those lines.`)
        + INGREDIENTS_JSON_INSTRUCTION
        + PREPARED_FOOD_INSTRUCTION;

      console.log(`[perf] claude_start=${Date.now() - t0}ms`);
      const firstReply = await callClaude([{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
          { type: 'text', text: identifyPrompt }
        ]
      }], system, env, 900, ctx);
      console.log(`[perf] claude_done=${Date.now() - t0}ms`);

      // API failure. NOT a bare apology (UX review): the user is usually
      // standing in a store holding the product, and "try again later"
      // strands them there. Route to the cheaper paths we already have —
      // a re-shot photo, or a typed product name, which goes through
      // OpenFoodFacts/search grounding instead of a vision call.
      if (firstReply === null) {
        await sendMessage(phone, SCAN_FAILED_RETRY, env);
        return true;
      }

      // Fallback: Claude sometimes ignores the PRODUCT: format and writes a
      // conversational response instead. If it mentions it can't read the ingredient
      // list but named the product, extract the name and continue as Branch B.
      let resolvedFirstReply = firstReply;
      const cantReadIngredients = /back (panel|label|photo)|ingredient[^.]*not.*(?:visible|readable|clear)|can'?t (?:see|read).*ingredient|send.*(?:back|clearer)|clearer (?:image|photo)/i.test(firstReply);
      if (cantReadIngredients && !firstReply.trim().toUpperCase().startsWith('PRODUCT:')) {
        const nameMatch = firstReply.match(/(?:this is (?:a )?|it'?s (?:a )?|see (?:this is (?:a )?)?|recognize[^a-z]*(?:as (?:a )?)?)([A-Z][A-Za-z0-9®™\s'-]{4,80})/);
        if (nameMatch) {
          resolvedFirstReply = `PRODUCT: ${nameMatch[1].trim()}`;
          console.log(`[image] format_fallback extracted="${nameMatch[1].trim()}"`);
        } else {
          // Regex couldn't extract the name from the conversational response.
          // Make a focused second call — just identify the product, nothing else.
          console.log(`[image] name_extract_retry latency=${Date.now() - t0}ms`);
          const retryReply = await callClaude([{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
              { type: 'text', text: 'What product is shown in this image? Reply in exactly this format and nothing else:\nPRODUCT: [full product name and brand]\nBARCODE: [the barcode digits, ONLY if clearly legible — omit this line entirely otherwise]' }
            ]
          }], system, env, 60, ctx);
          if (retryReply && retryReply.trim().toUpperCase().startsWith('PRODUCT:')) {
            resolvedFirstReply = retryReply.trim();
            console.log(`[image] name_extract_retry success="${retryReply.trim()}"`);
          } else {
            console.log(`[image] name_extract_retry failed response="${(retryReply || '').trim()}" latency=${Date.now() - t0}ms`);
            await sendMessage(phone, `I can see the front of the package but not the ingredient list 🙏🏾\n\nSend a photo of the back label — or just type the product name and I'll look it up instead.`, env);
            return true;
          }
        }
      }

      if (resolvedFirstReply.trim().toUpperCase().startsWith('DISH:')) {
        // Branch C (P1-29a): prepared/cooked food, not a packaged label. Render
        // immediately — deterministic, always uncertain, no second Claude call,
        // no evaluateVerdict (renderPreparedFoodVerdict never touches it, so
        // there's no path to a hard ✅/❌ here even if parsing gives odd input).
        const dishMatch = resolvedFirstReply.match(/DISH:\s*(.+?)\s*(?:\n|$)/i);
        const typicalMatch = resolvedFirstReply.match(/TYPICAL:\s*(.+)/i);
        const dishName = dishMatch ? dishMatch[1].trim() : 'This dish';
        const typicalConcerns = typicalMatch
          ? typicalMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
          : [];
        console.log(`[image] branch=C dish="${dishName}" concerns=${typicalConcerns.length} latency=${Date.now() - t0}ms`);

        const msg = renderPreparedFoodVerdict({
          dishName, typicalConcerns, productName: null, profileLabel: profile.profileLabel,
        });

        logScanHistory(env, ctx, phone, {
          input_kind: 'prepared_food',
          product_name: dishName,
          flagged_tags: [],
          verdict: 'uncertain',
          profile_snapshot: profile.profileLabel ? [profile.profileLabel] : [],
        });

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

      if (resolvedFirstReply.trim().toUpperCase().startsWith('PRODUCT:')) {
        // Branch B: product front — search for ingredients then call Claude again
        scanBranch = 'B';
        // Only the first line — Claude sometimes appends an explanation paragraph
        // after the "PRODUCT: <name>" line, which would pollute the search query.
        productName = resolvedFirstReply.trim().slice(8).split('\n')[0].trim() || null;
        console.log(`[image] branch=B product="${productName}" latency=${Date.now() - t0}ms`);

        // -- UPC fast-path (P1-29f) --------------------------------------
        // Try OpenFoodFacts BEFORE the Brave search, but only trust it past
        // two safeguards: a checksum-valid barcode (catches most misreads
        // for free, no API call) AND OpenFoodFacts' own product name
        // roughly matching what Claude independently identified (catches a
        // checksum-valid-but-wrong-product collision). Any failure at any
        // step falls straight through to the existing Brave path below,
        // completely unchanged — Brave stays the universal fallback.
        let snippets = null;
        const barcodeMatch = resolvedFirstReply.match(/BARCODE:\s*(\d+)/i);
        let barcode = barcodeMatch ? barcodeMatch[1].trim() : null;

        // Compound "PRODUCT + BARCODE" instructions are unreliable — Claude
        // often goes fully conversational instead (the existing
        // format_fallback/name_extract_retry paths above exist for exactly
        // this reason, pre-dating this feature). Same fix as those: a
        // dedicated, single-purpose follow-up call, only when the main
        // reply didn't already give us a barcode. Cheap (tiny max_tokens,
        // no re-analysis) — the cost this whole feature is trying to save
        // is the Brave search + noisy-snippet verdict call, not this.
        if (!barcode) {
          const barcodeReply = await callClaude([{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
              { type: 'text', text: 'Is there a barcode (UPC/EAN) visible in this image? If yes and the digits are clearly legible, reply with ONLY the digits, nothing else. If no barcode is visible or the digits are not clearly legible, reply with exactly: NONE' }
            ]
          }], system, env, 20, ctx);
          const digits = (barcodeReply || '').trim().replace(/\D/g, '');
          if (digits && digits === (barcodeReply || '').trim()) {
            barcode = digits;
            console.log(`[upc] dedicated_call_found upc=${barcode}`);
          } else {
            console.log(`[upc] dedicated_call_none response="${(barcodeReply || '').trim().slice(0, 20)}"`);
          }
        }

        if (barcode && validateUpcChecksum(barcode)) {
          const offResult = await lookupByUpc(barcode, env);
          if (offResult && productNamesRoughlyMatch(offResult.productName, productName)) {
            console.log(`[upc] hit upc=${barcode} product="${offResult.productName}"`);
            snippets = offResult.ingredientsText;
            upcUsed = barcode;
          } else {
            console.log(`[upc] miss upc=${barcode} reason=${offResult ? 'name_mismatch' : 'off_miss'}`);
          }
        } else if (barcode) {
          console.log(`[upc] miss upc=${barcode} reason=checksum_failed`);
        }

        // -- OFF name fallback, ahead of Brave ----------------------------
        // The barcode path above can only fire when a barcode is legible in
        // the photo, which on a front-of-pack shot it almost never is (the
        // barcode lives on the back, alongside the ingredient list that would
        // have made branch B unnecessary in the first place). Try the same
        // structured source keyed on the product NAME Claude already read
        // before falling back to Brave's marketing snippets. Gated on the
        // STRICT brand+token matcher, not the loose one the barcode path
        // uses — here the name is the only identity signal we have, so a
        // loose match would render another product's label as this one's.
        let offNameUsed = false;
        if (!snippets && productName) {
          const byName = await lookupIngredientsByName(productName, env);
          if (byName) {
            snippets = byName.ingredientsText;
            offNameUsed = true;
            console.log(`[off] name_sourced product="${byName.productName}" code=${byName.code || 'n/a'}`);
          }
        }

        if (!snippets) {
          snippets = productName ? await searchProductIngredients(productName, env) : null;
        }
        if (!snippets) {
          await sendMessage(phone,
            `I couldn't find ingredient info for ${productName || 'this product'} online. Can you send a photo of the back label or ingredients panel? 🙏🏾`,
            env);
          return true;
        }
        searchSnippets = (upcUsed || offNameUsed)
          ? `PRODUCT LOOKUP RESULTS — ${productName}\n` +
            `User sent a photo of the product front (no ingredient list visible). ` +
            `Ingredients resolved from ${upcUsed ? 'a barcode lookup' : 'a product-database lookup'}:\n\n${snippets}\n\n` +
            `Use this to identify ingredients. Do not invent ingredients.`
          : `PRODUCT SEARCH RESULTS — ${productName}\n` +
            `User sent a photo of the product front (no ingredient list visible).\n` +
            `Web snippets retrieved to identify ingredients:\n\n${snippets}\n\n` +
            `Use these to identify likely ingredients. If no clear ingredient list, ask for the back label. Do not invent ingredients.`;
        system = buildSystemPrompt(user, calendarData, '', searchSnippets);
        claudeMessages = [{
          role: 'user',
          content: (text || `Please check if ${productName} is safe for my diet based on the search results provided.`)
            + INGREDIENTS_JSON_INSTRUCTION
        }];
        // response will be set by the main callClaude below
      } else {
        // Branch A: ingredient list visible — first reply IS the full analysis
        scanBranch = 'A';
        console.log(`[image] branch=A latency=${Date.now() - t0}ms`);
        response = firstReply;
      }
    } catch (err) {
      console.log('Image processing error:', err.message);
      await sendMessage(phone, 'I could not process that image. Please try a clearer photo or type out the ingredients list.', env);
      return true;
    }
  } else {
    claudeMessages = [...buildHistoryMessages(user), { role: 'user', content: text }];
  }

  // -- Second Claude call for branch B and all text messages -----------------
  if (!response) {
    console.log(`[perf] claude_start=${Date.now() - t0}ms`);
    response = await callClaude(claudeMessages, system, env, scanBranch === 'B' ? 700 : 250, ctx);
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
  const taggedIngredients = retagAgainstWatchlist(parsedIngredients);
  response = strippedResponse;
  if (taggedIngredients?.length) {
    const tagged = taggedIngredients.filter(t => t.tag).length;
    const conflicts = taggedIngredients.filter(t => t.conflict).length;
    console.log(`[tagging] branch=${scanBranch || 'text'} ingredients=${taggedIngredients.length} tagged=${tagged} conflicts=${conflicts}`);
  }

  // -- "Is this healthy?" deflection, IMAGE case (P1-29d) --------------------
  // Applies to EVERY user, Jain included — unlike prepared-food (P1-29a),
  // there's no existing good behavior to preserve here: today a health
  // question gets Claude's own improvised nutrition commentary, which is
  // exactly the out-of-scope answer this piece exists to replace. Forced
  // disclosure mode (profile=null) regardless of the user's actual profile —
  // "healthy" doesn't map onto any diet restriction, so the body is always
  // the notable-ingredients disclosure, never a profile-based verdict. The
  // receipt line still shows the user's REAL profile (transparency), and
  // scan_branch !== null confirms Claude actually read a label (skip this
  // for e.g. a "can't read this" fallback with no scanBranch set).
  if (messageType === 'image' && scanBranch && RE_HEALTH_QUESTION.test(text)) {
    const disclosure = evaluateVerdict(taggedIngredients, null);
    const msg = renderVerdict({
      ...disclosure, productName, profileLabel: profile.profileLabel,
      hint: HEALTH_DEFLECTION_LINE,
    });
    await sendMessage(phone, msg, env);

    logScanHistory(env, ctx, phone, {
      input_kind: inputKind(),
      upc: upcUsed,
      product_name: productName,
      flagged_tags: [...new Set((taggedIngredients || []).map((t) => t.tag).filter(Boolean))],
      verdict: 'disclosure_only',
      profile_snapshot: profile.profileLabel ? [profile.profileLabel] : [],
    });

    const historyQuestion = `[sent a photo${productName ? ` of ${productName}` : ' of a food label'} asking if it's healthy]`;
    ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, msg), env));
    console.log(`[perf] sent=${Date.now() - t0}ms TOTAL health_deflection=true`);
    return true;
  }

  // -- New verdict engine (F2 #3c, P1-20..24) --------------------------------
  // Label scans with structured tags render through the CODE path: evaluate
  // the tags against the user's effective profile, then renderVerdict. The
  // verdict is computed in code from tags, so NONE of the legacy prose
  // correction-regex below runs for this path. Jain moved onto this same path
  // in the Jain migration (Phase 3) — CATEGORIES.jain (watchlist.js) carries
  // the per-ingredient nuance that used to live in strictness.js's THRESHOLD
  // table, with ingredient_overrides customizing per user. Any scan without
  // usable tags falls through to the existing prose path unchanged.
  const useNewEngine =
    messageType === 'image' && !!scanBranch && !!taggedIngredients?.length;
  if (useNewEngine) {
    // Verdict-consistency cache (P1-29e): identity is only knowable AFTER
    // Claude reads the label, so this can't skip the call above — what it
    // guarantees is narrower but is the literal ask: once identity is known,
    // a noisy re-extraction of the SAME product can never flip the verdict
    // the user already saw. Cache hit → reuse the stored decision verbatim;
    // miss → compute fresh and store it for the next re-scan.
    const cacheKey = await buildCacheKey(productName, taggedIngredients, profile);
    let evald = await getCachedVerdict(env, cacheKey);
    const cacheHit = !!evald;
    if (!evald) {
      evald = evaluateVerdict(taggedIngredients, profile);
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
      const u = evald.uncertain;
      if (u && u.source === 'dictionary' && (u.category === 'vegetarian' || u.category === 'vegan')) {
        const resolved = await resolveUncertainVeganStatus({
          productName, upc: upcUsed, category: u.category, env,
        });
        if (resolved === 'safe') {
          evald = evaluateVerdict(taggedIngredients, profile, { resolvedSafe: new Set([u.tag]) });
        }
      }
      await setCachedVerdict(env, cacheKey, evald);
    }
    // -- Pantry Check progress (P1-55, F5) ---------------------------------
    // Only NEW evidence counts (a cache hit is a re-scan of a product
    // already seen, same discipline as the category-ask flag_hits counter
    // below) — a re-scan can't advance the 3-item mission. While the
    // mission is active, its footer hint REPLACES the standard "why" hint
    // for this one scan (P1-21: at most one contextual hint) — a short,
    // deliberate override, not a permanent loss of the "why" reminder.
    const priorPantryCount = user.pantry_check_count || 0;
    const pantryActive = !!user.pantry_check_started_at && priorPantryCount < 3 && !cacheHit;
    const pantryHint = pantryActive ? nextPantryHint(priorPantryCount + 1) : null;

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
    const allergyHintActive = profile.hasProfile && !user.allergy_hint_shown_at && !hasConfirmedAllergy(user);
    const allergyHint = allergyHintActive
      ? 'Got allergies? Just tell me — like "peanut and sesame" — and I\'ll watch for them'
      : null;
    if (allergyHintActive) {
      ctx.waitUntil(updateUser(phone, { allergy_hint_shown_at: new Date().toISOString() }, env));
    }

    // -- Rotating footer hint (P1-53, F5) ----------------------------------
    // Pantry-check progress wins when active (already the more specific,
    // time-boxed message); the one-time allergy hint is next; otherwise
    // rotate through the general hint pool instead of always showing the
    // same "why" reminder.
    // A fresh number whose very first message is a photo skips the full
    // capabilities menu (worker.js) — their scan IS the intro. A one-line
    // identity prefix on this first verdict replaces it, so "who is Samta"
    // still gets answered without a second, separate message ahead of the
    // result they're actually waiting for.
    const imageIntro = (isNewUser && messageType === 'image')
      ? `Hi, I'm Samta 😄 I help check your ingredients so you can eat healthy.\n\n`
      : '';
    const verdictMsg = imageIntro + renderVerdict({
      ...evald, productName, hint: pantryHint || allergyHint || nextFooterHint(user.message_count),
    });

    // Two KV writes deferred off the hot path (P1 perf): the re-scan log and
    // the "why" snapshot both tolerate landing a few ms AFTER the reply — a
    // user can't physically type "why" faster than waitUntil drains — so
    // neither should block time-to-verdict. Best-effort; a failed write just
    // means the log is missing / "why" degrades to its no-recent-scan message.
    const latencyMs = Date.now() - t0;
    ctx.waitUntil((async () => {
      // KV scan log — mirrors the legacy path's log so both engines are inspectable.
      try {
        await env.KV.put(
          `log:image:${new Date().toISOString()}:${Math.random().toString(36).slice(2, 8)}`,
          JSON.stringify({
            productName, branch: scanBranch, engine: 'new', snippetsFound: !!searchSnippets,
            taggedIngredients, verdict: evald.verdict || evald.vegCall?.verdict, cacheHit,
            response: verdictMsg, latencyMs,
          }),
          { expirationTtl: 2592000 }
        );
      } catch {}
      // "why" snapshot (P1-25): the profile used for THIS verdict, so a later
      // "why" explains what was shown, not a fresh verdict against a profile
      // the user may have since changed. 24h TTL matches the acceptance window.
      try {
        await env.KV.put(
          `why:${phone}`,
          JSON.stringify({
            productName, taggedIngredients,
            profile: { hasProfile: profile.hasProfile, profileLabel: profile.profileLabel, restrictions: profile.restrictions, overrides: profile.overrides },
          }),
          { expirationTtl: 86400 }
        );
      } catch {}
    })());

    // Merges the diet ask onto this same send for a user's first-ever
    // disclosure verdict (item 3, 2026-07-24), falling back to a plain send
    // otherwise. MUST stay here, before the pantry-completion messages
    // below — moving it after them would let a pantry-completion message
    // jump ahead of the verdict itself (P1-28: the verdict is always the
    // first thing sent this turn). evald is already fully computed above,
    // so isDisclosure is safe to evaluate at this point.
    const dietAskFiredThisTurn = await sendVerdictWithOptionalDietAsk({
      phone, verdictMsg, user, intent, env, ctx, isDisclosure: evald.mode === 'disclosure',
    });
    console.log(`[perf] sent=${Date.now() - t0}ms TOTAL engine=new verdict=${evald.verdict || evald.vegCall?.verdict} cache=${cacheHit ? 'hit' : 'miss'}`);

    // Pantry Check count + completion report — a real, separate follow-up
    // message at count 3 (not just a footer line), same as the kitchen-
    // report offer. Silent-failing by construction: if pantryActive is
    // false (never invited, already completed, or this was a cache hit),
    // nothing below runs and nothing chases the user.
    if (pantryActive) {
      const newPantryCount = priorPantryCount + 1;
      const flaggedThisScan = evald.verdict === 'not_safe' || evald.verdict === 'uncertain' ? 1 : 0;
      const newPantryFlagged = (user.pantry_check_flagged_count || 0) + flaggedThisScan;
      await updateUser(phone, {
        pantry_check_count: newPantryCount,
        pantry_check_flagged_count: newPantryFlagged,
      }, env);
      if (newPantryCount >= 3) {
        await sendMessage(phone, buildPantryCompletionText(newPantryFlagged), env);
        // Item 5, discovery/menu surfacing (UX review): footer-hints.js
        // rotates capability mentions, but a user could go many scans
        // without ever landing on "menu" by chance. Pantry Check
        // completing is a natural, ONE-TIME graduation moment — they've
        // just proven out the core loop, this is the deliberate point to
        // lay out the full capability map once, rather than relying purely
        // on rotation. Fires exactly once per user (pantry_check_count only
        // crosses 3 a single time), same "earn its send" discipline as
        // every other one-time message in this file.
        const menu = getCapabilitiesMenu();
        await sendList(phone, menu.body, menu.buttonLabel, menu.rows, env, getWelcomeMessage());
      }
    }

    // scan_history (P1-26) — one row per scan. Deferred, never blocks the reply.
    logScanHistory(env, ctx, phone, {
      input_kind: inputKind(),
      upc: upcUsed,
      product_name: productName,
      flagged_tags: [...new Set(taggedIngredients.map((t) => t.tag).filter(Boolean))],
      verdict: evald.mode === 'disclosure' ? 'disclosure_only' : evald.verdict,
      profile_snapshot: profile.restrictions.length
        ? profile.restrictions.map((r) => r.label)
        : (profile.profileLabel ? [profile.profileLabel] : []),
    });

    // History write (deferred) so "what did I just scan?" resolves. verdictMsg
    // is footer-free here on purpose — history never sees the forward line.
    const historyQuestion = `[sent a photo${productName ? ` of ${productName}` : ' of a food label'}]`;
    ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, verdictMsg), env));

    // -- Variance-point ask trigger (P1-46; BAPS strictness removal) ------
    // Jain and BAPS only — variance-ask.js's findVariancePointToAsk already
    // resolves the correct category per-user internally (overlayCategoryFor),
    // so this outer check is a cheap early-out, not the safety mechanism:
    // it avoids building/serializing a pending record for every scan of
    // every other user. Historical note: honey is ALSO a vegan category
    // discriminator, which is exactly why findVariancePointToAsk resolves
    // by the user's OWN overlay rather than just checking tag membership
    // (caught before shipping in the Jain migration's Phase 2 PR — an
    // ungated tag-only check misfired on confirmed-Vegan users whose
    // verdict decided on honey). Reuses evald.deciding — the tag that JUST
    // decided this verdict — the single most relevant, timely thing to ask
    // about, not a separate re-scan. Same precedence family as the diet
    // ask: never two asks in one turn.
    let varianceAskFiredThisTurn = false;
    if (!dietAskFiredThisTurn && profile.restrictions.some((r) => r.category === 'jain' || r.category === 'baps')) {
      const varianceTag = findVariancePointToAsk(evald, user);
      if (varianceTag) {
        const ask = buildVarianceAsk(varianceTag);
        const rec = serializePending({ need: 'variance_pick', intent, tag: varianceTag });
        if (rec) {
          await updateUser(phone, { pending_action: rec }, env);
          await sendButtons(phone, ask.body, ask.buttons, env);
          varianceAskFiredThisTurn = true;
        }
      }
    }

    // -- Category ask trigger (P1-40/41, F4) -------------------------------
    // Layered-restriction / skipper follow-up: once confirmed dictionary
    // flags cross a category's discriminator threshold, ask that category's
    // own question IMMEDIATELY (P1-40: "don't wait for extra occasions") —
    // same precedence rule as the diet ask above, which also fires
    // regardless of any stale pending already in flight. An unanswered ask
    // must never permanently block a later, more specific one: with a
    // pending guard here, a user who ignores one ask (7-day strictness TTL)
    // would never see ANY contextual ask again for up to a week. Only
    // exception: never send two asks in the SAME turn (dietAskFiredThisTurn,
    // varianceAskFiredThisTurn).
    // Only NEW evidence counts. A cache hit means this exact product identity
    // was already scanned — re-counting it would let ONE product cross a
    // multi-hit threshold by itself (e.g. re-scanning a single dairy bar twice
    // = milk_solids:2 = vegan's minConfirmed), which contradicts the
    // consistency cache's own premise that a re-scan is the same evidence, not
    // new evidence. Reuse the cacheHit signal already computed above. The ask
    // logic still runs on a hit (in case an earlier ask was suppressed that
    // turn by the diet ask), it just doesn't inflate the counter.
    const incremented = !cacheHit;
    const updatedFlagHits = incremented ? incrementFlagHits(user, taggedIngredients) : (user.flag_hits || {});
    let categorySent = false;
    if (!dietAskFiredThisTurn && !varianceAskFiredThisTurn) {
      const currentScanTags = taggedIngredients.map((t) => t?.tag).filter(Boolean);
      const triggeredCat = findTriggeredCategory(user, updatedFlagHits, profile, currentScanTags);
      if (triggeredCat) {
        const ask = buildCategoryAsk(triggeredCat);
        const rec = serializePending({
          need: 'category_pick', intent,
          categoryId: triggeredCat, choices: ask.rows.map((r) => r.title),
        });
        if (rec) {
          await updateUser(phone, { pending_action: rec, flag_hits: updatedFlagHits }, env);
          // A 2-option ask (the common case) sends as one-tap buttons —
          // forcing a list's extra "open" step for a binary choice read as
          // one step too many (live finding, 2026-07-25). 3+ row asks
          // (dairy_free, eggless, vegetarian, vegan) stay list-only —
          // buildCategoryAsk only produces `buttons` when it's safe to.
          if (ask.buttons) {
            await sendButtons(phone, ask.body, ask.buttons, env);
          } else {
            await sendList(phone, ask.body, ask.buttonLabel, ask.rows, env, ask.fallbackText);
          }
          logAsk(env, ctx, phone, 'category_pick', 'shown');
          categorySent = true;
        }
      }
    }
    // Persist the counter only when it actually changed (a miss) and wasn't
    // already written alongside a category ask above.
    if (!categorySent && incremented) {
      ctx.waitUntil(updateUser(phone, { flag_hits: updatedFlagHits }, env));
    }

    // -- Kitchen report offer at 5th lifetime scan (P1-56, F5) -------------
    // Lowest-priority proactive addition — only offered when nothing else
    // asked this turn (same "never two asks in one turn" precedence as
    // above), and only ever once (kitchen_report_offered_at, same pattern
    // as diet_ask_sent_at). Scoped to this path only (not the prepared-food/
    // health-deflection/legacy-Jain branches, which don't share this ask
    // precedence machinery) — if the literal 5th scan lands on one of those,
    // the offer still fires on the next scan through here, still exactly
    // once, just not necessarily at scan #5 in that edge case.
    if (!dietAskFiredThisTurn && !varianceAskFiredThisTurn && !categorySent && !user.kitchen_report_offered_at) {
      // Cost review: skip the count query for users who plainly can't be at
      // scan 5 yet. Every scan is also a message (message_count increments
      // on every turn, scans included), so message_count is a strict upper
      // bound on scan count — if the user has sent fewer than 4 messages
      // EVER, they cannot have 4+ prior scans, so this scan can't be #5.
      // Saves a Supabase round-trip on every scan for the first few weeks
      // of a user's life, which is most of the user base at any given time.
      const priorScans = (user.message_count || 0) < 4 ? 0 : await getLifetimeScanCount(phone, env);
      if (priorScans + 1 >= 5) {
        const rec = serializePending({ need: 'kitchen_report_offer', intent });
        if (rec) {
          await updateUser(phone, { pending_action: rec, kitchen_report_offered_at: new Date().toISOString() }, env);
          await sendButtons(phone, `You've checked ${priorScans + 1} products — want your kitchen report?`, [
            { id: 'kitchen_yes', title: 'Show me' },
            { id: 'kitchen_no', title: 'No thanks' },
          ], env);
          logAsk(env, ctx, phone, 'kitchen_report_offer', 'shown');
        }
      }
    }

    return true;
  }

  // MULTILEVEL marker: the prompt emits this for an unset user when the verdict
  // is level-dependent. Detect before stripping — it drives the reactive ask.
  const multiLevelVerdict = /MULTILEVEL:\s*true/i.test(response);

  let cleanResponse = stripTags(response)
    .replace(/TODAY_IS_TITHI:\s*(true|false)/gi, '')
    .replace(/TODAY_TITHI_NAME:.*$/gim, '')
    .replace(/^.*MULTILEVEL:\s*true.*$/gim, '')
    .trim();

  // For unset users: Claude sometimes leads with ✋ NOT SAFE (wrong — treating
  // a level-dependent food like alcohol as always-banned) then self-corrects to
  // the proper threshold line. Strip the false opening, keep the threshold.
  if (!user.overlay_strictness) {
    // Leading false NOT SAFE followed by a threshold line (e.g. alcohol bug).
    cleanResponse = stripLeadingFalseVerdict(cleanResponse);
    // Transition phrases Claude adds when it knows strictness is unset:
    // "Since your strictness isn't set yet, here's where this falls: ✅ SAFE…"
    // Strip just the preamble clause, leave the threshold line intact.
    cleanResponse = cleanResponse
      .replace(/^[^\n]*\bstrictness(?:\s+isn?'?t?\s+set|'?s\s+not\s+set|\s+is(?:n'?t)?\s+set)\b[^:—]*[:—]\s*/im, '')
      .trim();
  }

  // Suppress any level menu Claude generated itself — the prompt tells it the
  // system appends that question, but it sometimes adds its own. We own the ask
  // (capped below), so strip Claude's unconditionally, or a menu would keep
  // appearing even after the cap. Our question is appended later, untouched.
  cleanResponse = stripLevelMenu(cleanResponse);

  // Guard: ⚠️ UNCERTAIN header but a ✗ line exists → always-banned ingredient
  // present. Claude sometimes picks UNCERTAIN when an uncertain ingredient
  // (natural flavors) co-exists with an always-banned one (gelatin), letting the
  // uncertain item "win" the header. Always-banned beats uncertain — upgrade.
  //
  // Gap 1: ✅ SAFE header + ✗ ingredient line (unset user) → must be NOT SAFE.
  // The hasSafeVerdict block below covers set users; unset users were unguarded.
  // ✗ at line-start is exclusively a label-scan ingredient marker — no false-positive risk.
  //
  // Gap 2: ✅ SAFE header + ⚠️ ingredient line (unset user) → must be UNCERTAIN.
  // ⚠️ appears in general responses too (warnings, notes), so this guard requires the
  // *Ingredients:* header to confirm we're actually in a label scan format.
  //
  // NONE of these apply when multiLevelVerdict is true: that means Claude already
  // gave the merged threshold line ("✅ SAFE if you're on a Flexible diet — ⚠️
  // uncertain on a Strict or Moderate diet..."), which correctly encodes SAFE at
  // the loosest level and uncertain/not-permitted at stricter ones in one line.
  // Blindly swapping "✅ SAFE" for "⚠️ UNCERTAIN" there mangled a CORRECT response
  // into "⚠️ UNCERTAIN if you're on a Flexible diet — ⚠️ uncertain on a Strict or
  // Moderate diet..." — these guards predate the merged-line format and were only
  // ever meant for the standalone all-or-nothing badges (case a/c, no marker).
  if (!multiLevelVerdict) {
    if (/^⚠️\s*UNCERTAIN/i.test(cleanResponse.trimStart()) && /^✗/m.test(cleanResponse)) {
      cleanResponse = cleanResponse.replace(/^⚠️\s*UNCERTAIN/, '✋ NOT SAFE');
      console.log('[verdict] upgraded UNCERTAIN→NOT SAFE: always-banned ✗ ingredient present');
    }

    if (!user.overlay_strictness && /^✅\s*SAFE/i.test(cleanResponse.trimStart())) {
      if (/^✗/m.test(cleanResponse)) {
        cleanResponse = cleanResponse.replace(/^✅\s*SAFE/, '✋ NOT SAFE');
        console.log('[verdict] upgraded SAFE→NOT SAFE (unset): ✗ ingredient present');
      } else if (/^\*Ingredients:\*\s*$/m.test(cleanResponse) && /^⚠️/m.test(cleanResponse)) {
        cleanResponse = cleanResponse.replace(/^✅\s*SAFE/, '⚠️ UNCERTAIN');
        console.log('[verdict] upgraded SAFE→UNCERTAIN (unset): ⚠️ ingredient in label scan');
      }
    }
  }

  // Strip self-correction blocks: Claude writes "Wait — [reason]\n\n[full corrected response]".
  // Keep only the corrected version after the "Wait" paragraph. Punctuation
  // right after "Wait" is REQUIRED ("Wait —", "Wait,", "Wait:") so legit
  // fasting text like "Wait until sunset..." or "Wait 48 minutes after
  // sunrise..." can never trigger the stripper and chop a real verdict.
  const waitMatch = cleanResponse.match(/\n\s*Wait\s*[—–\-,.:][^\n]*\n+((?:✋|✅|⚠️)[\s\S]+)/i);
  if (waitMatch) {
    cleanResponse = waitMatch[1].trim();
    console.log('[response] stripped self-correction block');
  }


  // -- Scan log (image only) --------------------------------------------------
  if (messageType === 'image' && scanBranch) {
    try {
      await env.KV.put(
        `log:image:${new Date().toISOString()}:${Math.random().toString(36).slice(2, 8)}`,
        JSON.stringify({ productName, branch: scanBranch, snippetsFound: !!searchSnippets, taggedIngredients, response: cleanResponse, latencyMs: Date.now() - t0 }),
        { expirationTtl: 2592000 }
      );
    } catch {}
  }

  // -- Tithi-claim guard: prevent hallucinated tithi claims -------------------
  const calendarHadToday = /TODAY_IS_TITHI:\s*true/i.test(calendarData);
  if (!calendarHadToday && TITHI_CLAIM_PATTERNS.some(p => p.test(cleanResponse))) {
    const sentences = cleanResponse.split(/(?<=[.!?])\s+/);
    cleanResponse = sentences.filter(s => !TITHI_CLAIM_PATTERNS.some(p => p.test(s))).join(' ').trim()
      || "Let me know what you'd like to check 🙏🏾";
  }

  // Food answers (typed or photo scan) must NOT carry a "Today is <tithi>"
  // line — the user asked about food, not the day. We no longer prepend it
  // (see send below); this strips it if the model opens with it anyway
  // ("Today is Pancham 🙏🏾", "Yes, today is Pancham"). Trailing char class is
  // emoji/punct only, so it can't eat a verdict or same-line content. Tithi/
  // fasting info belongs in the tithi journey (an explicit "is today tithi?").
  if (tithiFact) {
    const esc = m[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleanResponse = cleanResponse.replace(
      new RegExp(`^\\s*(?:yes|yeah|yep|yup)?[\\s,.!]*today is ${esc}[^\\w\\n]*(?:\\n+|$)`, 'i'),
      ''
    ).trim();
  }

  // -- Send ------------------------------------------------------------------
  // No more strictness nudge here (removed with the BAPS strictness-removal
  // migration — jain and baps were the only two communities whose prompts
  // ever emitted MULTILEVEL, and both are on RULES_GENERAL now, which never
  // does). shouldAskStrictness/getDietNudgeListPicker/the whole reactive
  // "specify your diet" picker are gone with strictness.js.
  if (!cleanResponse) cleanResponse = "Let me know what you'd like to check 🙏🏾";
  const isVerdict = /^(✅|✋|⚠️)/.test(cleanResponse.trimStart());
  // No "Today is <tithi>" line on food answers — typed OR scanned. The user
  // asked about food; the day/fast isn't part of that answer. (The tithi
  // journey still shows it, because there the user explicitly asked.) The
  // leading-restatement strip above is the backstop if the model adds it.
  await sendMessage(phone, cleanResponse, env);

  // scan_history (P1-26) — one row per scan, legacy (Jain) path. Mirrors the
  // new-engine write above; gated on isVerdict so non-verdict replies (e.g.
  // "send a clearer photo") don't log a row. Deferred, never blocks the reply.
  if (messageType === 'image' && scanBranch && isVerdict) {
    const legacyVerdict = /^✅/.test(cleanResponse) ? 'safe'
      : /^✋/.test(cleanResponse) ? 'not_safe'
      : 'uncertain';
    logScanHistory(env, ctx, phone, {
      input_kind: inputKind(),
      upc: upcUsed,
      product_name: productName,
      flagged_tags: [...new Set((taggedIngredients || []).map((t) => t.tag).filter(Boolean))],
      verdict: legacyVerdict,
      profile_snapshot: profile.profileLabel
        ? [profile.profileLabel, profile.strictness].filter(Boolean)
        : [],
    });
  }

  // -- Food follow-up pending ------------------------------------------------
  // Set when Claude ended with a question OR generated a numbered menu.
  // Numbered menus (e.g. "1 — X\n2 — Y") need the same pending so the user's
  // "2" reply falls through to Claude (which sees the menu in history) instead
  // of hitting the orphaned-bare-number trap.
  const hasNumberedMenu = /^[1-9][\s.—–-]/m.test(cleanResponse);
  if (cleanResponse.trimEnd().endsWith('?') || hasNumberedMenu) {
    const rec = serializePending({ need: 'food_followup', intent });
    if (rec) await updateUser(phone, { pending_action: rec }, env);
  }
  console.log(`[perf] sent=${Date.now() - t0}ms TOTAL`);

  // -- History (deferred) ----------------------------------------------------
  // Captionless images used to store q='' which buildHistoryMessages silently
  // drops — the scan never entered history and "what did we just discuss?"
  // answered from an older exchange. Store a photo placeholder instead.
  const historyQuestion = text || (messageType === 'image'
    ? `[sent a photo${productName ? ` of ${productName}` : ' of a food label'}]`
    : text);
  ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, cleanResponse), env));

  return true;
}
