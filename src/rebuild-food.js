// Handles food questions (text) and label/product image scans.
// This is the default journey — everything that isn't claimed by another handler.

import { formatEventsForClaude } from './calendar.js';
import { callClaude, CLAUDE_UNAVAILABLE } from './claude.js';
import { sendMessage, sendList } from './whatsapp.js';
import { updateUser } from './database.js';
import { buildSystemPrompt, buildHistoryMessages, buildHistoryUpdate, stripTags, stripLevelMenu, stripLeadingFalseVerdict, verdictFooter } from './utils.js';
import { searchProductIngredients } from './search.js';
import { validateUpcChecksum, productNamesRoughlyMatch, lookupByUpc } from './off-lookup.js';
import { serializePending } from './pending.js';
import { getDietNudgeListPicker, DIET_PICKLIST } from './onboarding.js';
import { incrementFlagHits, findTriggeredCategory, buildCategoryAsk } from './category-ask.js';
import { recordAskSent } from './ask-queue.js';
import { labelFor, ORDINAL, LEVELS, shouldAskStrictness, gatedViolationInLine, effectiveRestrictions } from './profiles.js';
import { INGREDIENTS_JSON_INSTRUCTION, PREPARED_FOOD_INSTRUCTION } from './prompts.js';
import { parseIngredientsJson, retagAgainstWatchlist } from './ingredient-tagging.js';
import { evaluateVerdict } from './verdict-eval.js';
import { renderVerdict, renderPreparedFoodVerdict } from './verdict.js';
import { logScanHistory } from './scan-history.js';
import { buildCacheKey, getCachedVerdict, setCachedVerdict } from './verdict-cache.js';

const TITHI_CLAIM_PATTERNS = [
  /\btoday\s+is\s+(a\s+)?(?:beej|bij|chaturdashi|chaumasi|paryushan(?:a)?|ekadashi|atthai|attham|chhath|punam|ashtami|nom|amavasya|purnima|fast day|tithi)\b/i,
  /\b(?:it\s+is|it'?s)\s+(?:beej|bij|chaturdashi|chaumasi|paryushan(?:a)?|ekadashi|atthai|attham|chhath|punam|ashtami|nom|amavasya|purnima)\b/i,
  /\bno food (?:should be eaten )?until tomorrow\b/i,
  /\btoday\s+is\s+a\s+fast(?:ing)?\s+day\b/i,
];

// Bare greeting ONLY — anchored at both ends so a real question that happens
// to open with "Hello" ("Hello can I eat potato?") still counts as a genuine
// food ask and doesn't suppress the strictness question. True bare greetings
// never reach this handler anyway (worker.js's isBareGreeting intercepts them
// earlier), so this is a backstop, not the primary guard.
function isLikelyGreeting(text) {
  return /^(hi|hello|hey|jai jinendra|namaste|hola)\b\s*[!.?]?$/i.test((text || '').trim());
}

// "Is this healthy?" deflection (P1-29d): the nutrition-panel engine is CUT
// from the product, permanently, not deferred (BUSINESS_PLAN §3). Matched
// against typed text or an image caption — never against Claude's own prose,
// so the deflection is always scripted, never improvised by the model.
const RE_HEALTH_QUESTION = /\b(?:is (?:this|it) (?:healthy|nutritious|unhealthy|good for (?:me|you|my )?health)|how healthy (?:is|are)|healthy or (?:not|unhealthy))\b/i;
const HEALTH_DEFLECTION_LINE = 'I check ingredients, not nutrition.';

// context = { messageType, imagePromise, calendarEvents, t0, ctx }
export async function handleRebuildFood(phone, text, user, intent, env, context) {
  const { messageType, imagePromise, calendarEvents, t0, ctx } = context;

  // -- Calendar data ---------------------------------------------------------
  // Only Jain users need it, and only when the query touches fasting/tithi/today.
  // Pure ingredient or label checks don't need upcoming events — skipping saves
  // tokens in the dynamic prompt block (the only block that isn't prompt-cached).
  // Always include calendar for Jain users — even plain food questions need
  // today's tithi status so Claude doesn't hallucinate yesterday's fast from history.
  const needsCalendar = user.community === 'jain';
  const calendarData = needsCalendar
    ? formatEventsForClaude(calendarEvents, user.timezone, 3)
    : '';

  const m = calendarData.match(/TODAY_IS_TITHI:\s*true[\s\S]*?TODAY_TITHI_NAME:\s*(.+)/i);
  const tithiFact = m ? `Today is ${m[1].trim()} 🙏🏾\n\n` : '';

  // Hoisted early (used to be computed after the Claude call) — the prepared-
  // food photo branch (P1-29a) needs to know legacyOverlay BEFORE building the
  // image prompt, so Jain users never see the new DISH: instruction at all and
  // keep their exact current behavior (P1-61).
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
        // Jain users deliberately never see this (P1-29a) — see prompts.js.
        + (profile.legacyOverlay ? '' : PREPARED_FOOD_INSTRUCTION);

      console.log(`[perf] claude_start=${Date.now() - t0}ms`);
      const firstReply = await callClaude([{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
          { type: 'text', text: identifyPrompt }
        ]
      }], system, env, 900, ctx);
      console.log(`[perf] claude_done=${Date.now() - t0}ms`);

      // API failure — apologise and stop. No history write, no strictness ask.
      if (firstReply === null) {
        await sendMessage(phone, CLAUDE_UNAVAILABLE, env);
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
            await sendMessage(phone, `I can see the front of the package but not the ingredient list. Can you send a photo of the back label? 🙏🏾`, env);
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
        await sendMessage(phone, msg + verdictFooter(true, env.BOT_WA_LINK), env);

        logScanHistory(env, ctx, phone, {
          input_kind: 'prepared_food',
          product_name: dishName,
          flagged_tags: [],
          verdict: 'uncertain',
          profile_snapshot: profile.profileLabel ? [profile.profileLabel] : [],
        });

        const historyQuestion = `[sent a photo of ${dishName}]`;
        ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, historyQuestion, msg), env));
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

        if (!snippets) {
          snippets = productName ? await searchProductIngredients(productName, env) : null;
        }
        if (!snippets) {
          await sendMessage(phone,
            `I couldn't find ingredient info for ${productName || 'this product'} online. Can you send a photo of the back label or ingredients panel? 🙏🏾`,
            env);
          return true;
        }
        searchSnippets = upcUsed
          ? `PRODUCT LOOKUP RESULTS — ${productName}\n` +
            `User sent a photo of the product front (no ingredient list visible). ` +
            `Ingredients resolved from a barcode lookup:\n\n${snippets}\n\n` +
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

  // API failure — apologise and stop. No verdict correction, no history write.
  if (response === null) {
    await sendMessage(phone, CLAUDE_UNAVAILABLE, env);
    return true;
  }

  // -- Structured ingredient tagging (P1-20) ---------------------------------
  // On label scans Claude appends INGREDIENTS_JSON after its prose. Parse it
  // out and STRIP it from `response` BEFORE any verdict-correction regex or
  // stripTags runs — the block must never leak, and its brackets/digits must
  // not confuse the numbered-menu / ends-with-"?" heuristics below. A missing
  // or malformed block is a no-op: prose passes through exactly as today.
  // Captured for logging now; the renderer consumes it in the next F2 step.
  const { ingredients: parsedIngredients, stripped: strippedResponse } = parseIngredientsJson(response);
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
    await sendMessage(phone, msg + verdictFooter(true, env.BOT_WA_LINK), env);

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
  // Non-Jain label scans with structured tags render through the CODE path:
  // evaluate the tags against the user's effective profile, then renderVerdict.
  // The verdict is computed in code from tags, so NONE of the legacy prose
  // correction-regex below runs for this path. Jain users (legacyOverlay — see
  // profiles.js) and any scan without usable tags fall through to the existing
  // prose path unchanged, so existing behavior is fully preserved for them.
  // (profile is computed near the top of this function now — see hoist note.)
  const useNewEngine =
    messageType === 'image' && !!scanBranch && !!taggedIngredients?.length && !profile.legacyOverlay;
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
      await setCachedVerdict(env, cacheKey, evald);
    }
    const verdictMsg = renderVerdict({ ...evald, productName, hint: 'Reply "why" for details' });
    const footer = verdictFooter(true, env.BOT_WA_LINK);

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

    await sendMessage(phone, verdictMsg + footer, env);
    console.log(`[perf] sent=${Date.now() - t0}ms TOTAL engine=new verdict=${evald.verdict || evald.vegCall?.verdict} cache=${cacheHit ? 'hit' : 'miss'}`);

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

    // -- Post-first-scan diet ask (P1-39, F4) ------------------------------
    // The primary profiling path: right after the FIRST disclosure-mode
    // verdict (never before value, per §4.5), spend the one ask on the diet
    // picklist. Fires once per user, ever — diet_ask_sent_at is the
    // persistent one-time marker (independent of whether they answer or
    // skip). A SEPARATE message, appended after the verdict, never instead
    // of it (P1-28). Only for disclosure-mode users — a confirmed profile
    // (incl. legacy Jain) never sees this.
    //
    // Ask-queue governor retrofit (P1-31, first call site): diet-ask stays
    // EXEMPT from the shared session budget (mayAsk) — it's a once-per-
    // lifetime ask, the PRD's own "highest ask-queue priority" item, not a
    // recurring interrogation the budget is meant to throttle. It DOES now
    // record into the shared ledger (recordAskSent) when it fires, so the
    // next call site retrofitted onto the governor (category-ask) correctly
    // sees "an ask already went out this session" via the governor itself,
    // not just this local same-turn flag.
    let dietAskFiredThisTurn = false;
    if (evald.mode === 'disclosure' && !user.diet_ask_sent_at) {
      const rec = serializePending({ need: 'diet_pick', intent });
      if (rec) {
        await updateUser(phone, { pending_action: rec, diet_ask_sent_at: new Date().toISOString() }, env);
        await sendList(phone, DIET_PICKLIST.body, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, DIET_PICKLIST.fallbackText);
        dietAskFiredThisTurn = true;
        ctx.waitUntil(recordAskSent(phone, env));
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
    // exception: never send two asks in the SAME turn (dietAskFiredThisTurn).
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
    if (!dietAskFiredThisTurn) {
      const triggeredCat = findTriggeredCategory(user, updatedFlagHits, profile);
      if (triggeredCat) {
        const ask = buildCategoryAsk(triggeredCat);
        const rec = serializePending({
          need: 'category_pick', intent,
          categoryId: triggeredCat, choices: ask.rows.map((r) => r.title),
        });
        if (rec) {
          await updateUser(phone, { pending_action: rec, flag_hits: updatedFlagHits }, env);
          await sendList(phone, ask.body, ask.buttonLabel, ask.rows, env, ask.fallbackText);
          categorySent = true;
        }
      }
    }
    // Persist the counter only when it actually changed (a miss) and wasn't
    // already written alongside a category ask above.
    if (!categorySent && incremented) {
      ctx.waitUntil(updateUser(phone, { flag_hits: updatedFlagHits }, env));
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
  if (!user.strictness) {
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

    if (!user.strictness && /^✅\s*SAFE/i.test(cleanResponse.trimStart())) {
      if (/^✗/m.test(cleanResponse)) {
        cleanResponse = cleanResponse.replace(/^✅\s*SAFE/, '✋ NOT SAFE');
        console.log('[verdict] upgraded SAFE→NOT SAFE (unset): ✗ ingredient present');
      } else if (/^\*Ingredients:\*\s*$/m.test(cleanResponse) && /^⚠️/m.test(cleanResponse)) {
        cleanResponse = cleanResponse.replace(/^✅\s*SAFE/, '⚠️ UNCERTAIN');
        console.log('[verdict] upgraded SAFE→UNCERTAIN (unset): ⚠️ ingredient in label scan');
      }
    }
  }

  // -- Verdict correction -------------------------------------------------------
  // Runs only when strictness is set (we know the user's actual level).
  if (user.strictness) {
    const lvl = user.strictness; // canonical key, e.g. 'flex' | 'very_strict'
    // The prompt refers to levels by their label ("Flex", "Very Strict"). Match
    // either the label or the raw key so corrections fire regardless of phrasing.
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lvlAlt = `(?:${esc(labelFor(lvl))}|${esc(lvl)})`;

    // Case 1: Claude self-corrected — wrote ✋ NOT SAFE but closing line confirms it's safe.
    // Flip verdict, fix all ✗ ingredient lines, strip the correction paragraph.
    const hasNotSafeVerdict = /^✋\s*NOT SAFE/i.test(cleanResponse.trimStart());
    const selfCorrectionLine = /\n[^\n]*\b(?:safe for you overall|this is safe for you|are allowed[^.]*safe)\b[^\n]*$/i;
    if (hasNotSafeVerdict && selfCorrectionLine.test(cleanResponse)) {
      cleanResponse = cleanResponse
        .replace(/✋\s*NOT SAFE/, '✅ SAFE')
        .replace(/^✗([^\n]*)/gm, '✓$1')
        .replace(selfCorrectionLine, '')
        .trim();
      cleanResponse += '\nAll good 🙏🏾';
      console.log(`[verdict] self_correction detected, corrected not_safe→safe strictness=${lvl}`);
    }

    // Fix contradictory lines: ✓ symbol but body says "not permitted at [level]".
    cleanResponse = cleanResponse.replace(
      /^✓([^\n]*\bnot permitted at\b[^\n]*)$/gm, '✗$1'
    );

    // Gated-ingredient backstop: a Flexible-only food (or its starch/flour/
    // powder derivative) marked ✓/allowed for a user BELOW Flexible means
    // Claude dropped the DERIVATIVES RULE — e.g. "✓ Potato starch — permitted
    // at Moderate" for a Moderate user (potato starch = potato = Flexible only).
    // The guards below miss it (the ✓ line is self-consistently wrong: a
    // POSITIVE "permitted at <their level>" claim, no ✗, no "not permitted").
    // Assert the threshold from the table: flip the offending line to ✗ with
    // the real status. The Case 2 check right after then downgrades the header.
    const userOrd = ORDINAL[lvl];
    let gatedViolation = false;
    if (userOrd < 3) {
      cleanResponse = cleanResponse.split('\n').map(line => {
        const food = gatedViolationInLine(line, userOrd);
        if (!food) return line;
        gatedViolation = true;
        return line
          .replace(/^✓/, '✗')
          .replace(/\s+[—–-]\s+.*$/, ` — ${food}, not permitted at ${labelFor(lvl)}`);
      }).join('\n');
      if (gatedViolation) {
        console.log(`[verdict] gated_ingredient flip strictness=${lvl}`);
        // Drop a trailing all-clear/"Enjoy" line — it contradicts the ✗ we
        // just wrote and the NOT SAFE header Case 2 is about to set.
        cleanResponse = cleanResponse
          .replace(/\n[^\n]*\b(?:enjoy|all (?:good|clear|dairy)[^\n]*|safe (?:at|for) (?:you|your)[^\n]*)\b[^\n]*$/i, '')
          .trim();
      }
    }

    // Case 2: Claude pre-decided ✅ SAFE but correctly flagged an ingredient below.
    const hasSafeVerdict = /^✅\s*SAFE/i.test(cleanResponse.trimStart());

    // Bug fix: allow optional words between "at" and the level name
    // e.g. "not permitted at your Moderate level" would previously not match.
    const notPermittedHere =
      new RegExp(`not permitted at (?:\\w+ )?${lvlAlt}`, 'i').test(cleanResponse) ||
      new RegExp(`not (?:safe|allowed) at (?:\\w+ )?${lvlAlt}`, 'i').test(cleanResponse);

    // Bug fix: detect when Claude names a threshold more relaxed than the user's level,
    // meaning the food is NOT permitted at the user's current level.
    // e.g. "Eggs are permitted at Relaxed" for a Flex user → eggs are NOT safe at Flex.
    const moreRelaxedLabels = LEVELS
      .filter(k => ORDINAL[k] > ORDINAL[lvl])
      .map(k => labelFor(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const permittedAtMoreRelaxed = moreRelaxedLabels.length > 0 && (() => {
      const lbls = moreRelaxedLabels.join('|');
      return (
        new RegExp(`\\bonly(?:\\s+(?:permitted|allowed))?\\s+at\\s+(?:${lbls})\\b`, 'i').test(cleanResponse) ||
        new RegExp(`\\b(?:permitted|allowed)\\s+only\\s+at\\s+(?:${lbls})\\b`, 'i').test(cleanResponse) ||
        new RegExp(`\\bpermitted at\\s+(?:${lbls})\\b`, 'i').test(cleanResponse)
      );
    })();

    const hasFlaggedIngredient =
      /^✗/m.test(cleanResponse) ||
      notPermittedHere ||
      new RegExp(`at ${lvlAlt}[^.]*not be permitted`, 'i').test(cleanResponse) ||
      new RegExp(`at ${lvlAlt}[^.]*not safe`, 'i').test(cleanResponse) ||
      new RegExp(`at ${lvlAlt}[^.]*would not`, 'i').test(cleanResponse) ||
      /i.?d skip this/i.test(cleanResponse) ||
      permittedAtMoreRelaxed;
    if (hasSafeVerdict && hasFlaggedIngredient) {
      cleanResponse = cleanResponse.replace(/✅\s*SAFE/, '✋ NOT SAFE');
      console.log(`[verdict] corrected safe→not_safe strictness=${lvl} permittedAtMoreRelaxed=${permittedAtMoreRelaxed}`);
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

  // -- Strictness nudge -------------------------------------------------------
  // Nudge the unset user to specify their diet ONLY when this answer was
  // level-dependent — Claude signals that with the MULTILEVEL marker (a food/
  // label/medicine verdict that changes with level). Safe-at-all-levels and
  // never-permitted answers carry no marker, so casual chatter ("thanks",
  // "who are you") that falls through classify's default `general` bucket
  // never triggers a nudge. No lifetime cap — this fires on every MULTILEVEL
  // verdict, since it's a single inline button rather than a blocking ask.
  // Gap 3: if the final verdict is ✋ NOT SAFE (always-banned), suppress the
  // nudge even if Claude wrongly emitted MULTILEVEL:true — gelatin fails at
  // every level, so the level is irrelevant.
  const responseIsAlwaysBanned = /^✋\s*NOT SAFE/i.test(cleanResponse.trimStart());

  // Backstop: an UNSET user getting "your <Level> level" (a stale level pulled
  // from conversation history) OR bare "your level" (e.g. "your level isn't
  // set yet" — Claude misapplying the STRICTNESS TRAP template, meant for
  // strictness-SET users, to an unset one) both mean the response didn't
  // follow the unset-user threshold-line format. Treat it as level-dependent
  // so the nudge still goes out and the user can set a real level — even when
  // the malformed verdict opens with NOT SAFE (that came from the bad
  // template, not an always-banned food).
  const claimsLevelWhileUnset = !user.strictness &&
    /\byour\s+(?:strict|moderate|flex\w*|strictness)?\s*level\b/i.test(cleanResponse);
  if (claimsLevelWhileUnset) console.log('[verdict] unset_user_level_claim — history contamination, forcing strictness ask');

  const needsStrictnessAsk = shouldAskStrictness({
    strictnessSet: !!user.strictness,
    multiLevelVerdict: (multiLevelVerdict && !responseIsAlwaysBanned) || claimsLevelWhileUnset,
    isFasting: intent.prompt_blocks.includes('fasting'),
    isGreeting: isLikelyGreeting(text),
  });

  const setPendingThisTurn = needsStrictnessAsk;
  if (setPendingThisTurn) {
    const rec = serializePending({ need: 'strictness', intent });
    if (rec) await updateUser(phone, { pending_action: rec }, env);
  }

  // -- Send ------------------------------------------------------------------
  // Footer goes on label scans only, and only at send time — cleanResponse
  // itself stays footer-free so the followup-pending check and history never
  // see it. Two suppressions:
  //   - strictness nudge appended this turn: the footer would sit between the
  //     verdict and the picker (a second "close")
  //   - non-verdict replies ("send a clearer photo", fallback text): nothing
  //     was checked, so "checked with Samta" would be wrong
  if (!cleanResponse) cleanResponse = "Let me know what you'd like to check 🙏🏾";
  const isVerdict = /^(✅|✋|⚠️)/.test(cleanResponse.trimStart());
  const footer = verdictFooter(
    messageType === 'image' && isVerdict && !setPendingThisTurn,
    env.BOT_WA_LINK
  );
  // No "Today is <tithi>" line on food answers — typed OR scanned. The user
  // asked about food; the day/fast isn't part of that answer. (The tithi
  // journey still shows it, because there the user explicitly asked.) The
  // leading-restatement strip above is the backstop if the model adds it.
  await sendMessage(phone, cleanResponse + footer, env);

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

  // The nudge is a SEPARATE, short message — never appended to the verdict.
  // WhatsApp caps interactive message bodies at 1024 chars, and label-scan
  // verdicts (full ingredient lists) routinely blow past that; bundling the
  // picker into that body made the send fail silently and fall back to a
  // plain numbered list. Kept short here, it always stays well under the cap.
  // A single "Choose your diet" opener (not 3 buttons shown up front) — the
  // blurbs are in the body, read before tapping. The sheet rows carry NO
  // description: WhatsApp echoes a tapped row's title AND description back
  // into the chat as "what the user sent", so a description-less row keeps
  // that echo to just the level name. ids '1'..'3' = the typed tokens, so a
  // tap resolves through the exact same pending path as a typed digit.
  if (setPendingThisTurn) {
    const { body, buttonLabel, rows } = getDietNudgeListPicker(user.community);
    await sendList(phone, body, buttonLabel, rows, env);
  }

  // -- Food follow-up pending ------------------------------------------------
  // Set when Claude ended with a question OR generated a numbered menu.
  // Numbered menus (e.g. "1 — X\n2 — Y") need the same pending so the user's
  // "2" reply falls through to Claude (which sees the menu in history) instead
  // of hitting the orphaned-bare-number trap.
  const hasNumberedMenu = /^[1-9][\s.—–-]/m.test(cleanResponse);
  if (!setPendingThisTurn && (cleanResponse.trimEnd().endsWith('?') || hasNumberedMenu)) {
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
