// Samta v2.5
// ============================================
// worker.js — Main Cloudflare Worker handler
// location.js now used only by rebuild-restaurant.js
// ============================================
import { classify } from './src/classify.js';
import { readPending, serializePending } from './src/pending.js';
import { rulesFor, rulesForNumber, FAST_MENU_LIST, UPVAS_MENU_BUTTONS } from './src/fasting-rules.js';
import { handleRebuildSunset, rebuildSunsetClaims } from './src/rebuild-sunset.js';
import { handleRebuildRestaurant, rebuildRestaurantClaims } from './src/rebuild-restaurant.js';
import { handleCityUpdate, cityUpdateClaims } from './src/rebuild-city-update.js';
import { handleProfileUpdate, profileUpdateClaims } from './src/rebuild-profile-update.js';
import { handleRebuildTithi, tithiClaims } from './src/rebuild-tithi.js';
import { getUser, createUser, updateUser, fetchPendingAction, fetchProfile, normalizeUserProfile } from './src/database.js';
import { routeFallback } from './src/route-fallback.js';
import { sendMessage, sendButtons, sendList, sendReaction, getImageAsBase64 } from './src/whatsapp.js';
import { handleRebuildFood } from './src/rebuild-food.js';
import { commitReminder, confirmText, dispatchDueReminders } from './src/reminders.js';
import { getWelcomeMessage, getCapabilitiesMenu, DIET_PICK_MAP, getStrictnessButtons } from './src/onboarding.js';
import { resolveCategoryPick } from './src/category-ask.js';
import { buildOverlayCustomizePicker } from './src/variance-ask.js';
import { getCalendarCached, getTodayAndUpcomingEvents } from './src/calendar.js';
import { hashPhone, extractInteractiveText } from './src/utils.js';
import { logEvent } from './src/events.js';
import { handleCommand, isBareGreeting, isHelpRequest, armDeleteConfirmation } from './src/commands.js';
import { PANTRY_CHECK_INVITE } from './src/pantry-check.js';
import { deriveAcquiredVia } from './src/acquisition.js';
import { logAsk } from './src/ask-events.js';
// ────────────────────────────────────────────────────────────────────────────
// Constants
// ────────────────────────────────────────────────────────────────────────────

// NOTE: 'interactive' and 'button' are NOT dropped — they're normalized to
// text below (a button tap becomes the exact token the typed flow accepts).
const SILENT_DROP_TYPES = new Set([
  'reaction', 'system', 'unsupported', 'unknown'
]);

const CITY_JOURNEY_NAMES = new Set(['sunset', 'restaurant', 'city_update', 'tithi']);

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────
// P1-44 (F4): picking Swaminarayan from either the diet picklist or a
// category ask chains BAPS's own strictness question immediately, instead of
// waiting for the reactive MULTILEVEL fallback on their next verdict. Jain
// no longer chains here (Jain migration Phase 3) — Jain defaults to the
// strictest ruleset and customizes contextually via the variance-point ask
// (P1-46, src/variance-ask.js) instead of an upfront strictness level.
// Returns the strictness-pending record to fold into the caller's OWN profile
// write (so a Swaminarayan pick is a single updateUser, not a
// pending_action:null write immediately overwritten by a second write here),
// plus the community whose buttons to send. Null when this overlay has no
// strictness scale. Send the buttons with sendStrictnessButtons AFTER the
// caller's confirmation message.
function strictnessChainFor(religiousOverlay) {
  if (religiousOverlay !== 'swaminarayan') return null;
  const rec = serializePending({ need: 'strictness', intent: { journey: 'food', params: {} } });
  if (!rec) return null;
  return { rec, community: 'baps' };
}

async function sendStrictnessButtons(phone, community, env) {
  const { body, buttons } = getStrictnessButtons(community);
  await sendButtons(phone, body, buttons, env);
}

function defaultTimezoneFromPhone(phone) {
  if (phone.startsWith('91')) return 'Asia/Kolkata';
  if (phone.startsWith('44')) return 'Europe/London';
  if (phone.startsWith('971')) return 'Asia/Dubai';
  if (phone.startsWith('65')) return 'Asia/Singapore';
  if (phone.startsWith('61')) return 'Australia/Sydney';
  if (phone.startsWith('254')) return 'Africa/Nairobi';
  if (phone.startsWith('27')) return 'Africa/Johannesburg';
  return 'America/New_York';
}

// ────────────────────────────────────────────────────────────────────────────
// Worker
// ────────────────────────────────────────────────────────────────────────────

export default {
  async scheduled(event, env, ctx) {
    // Midnight UTC — pre-warm the Jain calendar cache for the day.
    if (event.cron === '0 0 * * *') {
      try {
        const events = await getTodayAndUpcomingEvents();
        await env.KV.put('jain_calendar_events', JSON.stringify(events), { expirationTtl: 86400 });
        console.log('Calendar cache pre-warmed:', events.length, 'events');
      } catch (err) {
        console.log('Scheduled calendar refresh error:', err.message);
      }
      return;
    }

    // Every 15 min — dispatch due reminders. A short-lived KV lock ensures two
    // overlapping cron runs never double-process the same queue (the only true
    // concurrency hazard for the sent-flag read-modify-write).
    const lock = await env.KV.get('reminder:lock');
    if (lock) {
      console.log('[reminder] dispatch skipped — lock held');
      return;
    }
    await env.KV.put('reminder:lock', '1', { expirationTtl: 300 });
    try {
      await dispatchDueReminders(env);
    } catch (err) {
      console.log('[reminder] dispatch error:', err.message);
    } finally {
      try { await env.KV.delete('reminder:lock'); } catch {}
    }
  },

  async fetch(req, env, ctx) {

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');
      if (mode === 'subscribe' && token === env.VERIFY_TOKEN) {
        return new Response(challenge, { status: 200 });
      }

      return new Response('Forbidden', { status: 403 });
    }

    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    // Verify WhatsApp webhook signature (X-Hub-Signature-256)
    const rawBody = await req.text();
    if (env.APP_SECRET) {
      const sig = req.headers.get('x-hub-signature-256') || '';
      const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(env.APP_SECRET),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
      );
      const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
      const expected = 'sha256=' + Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('');
      if (sig !== expected) return new Response('Unauthorized', { status: 401 });
    }

    let body;
    try { body = JSON.parse(rawBody); } catch { return new Response('OK', { status: 200 }); }
    // Extract phone early so the catch block can notify the user on any downstream error.
    const debugPhone = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from;

    try {

      const statuses = body?.entry?.[0]?.changes?.[0]?.value?.statuses;
      if (statuses) return new Response('OK', { status: 200 });

      const message = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
      if (!message) return new Response('OK', { status: 200 });

      
      const phone = message.from;
      const messageId = message.id;
      const u = await hashPhone(phone);

      // -- Interactive replies: normalize taps to text BEFORE any type checks.
      // The payload id is the exact token the typed flow accepts ("1".."3",
      // "yes", "YES"), so everything downstream — classify, pendings, guards —
      // works unchanged. rawMessageType keeps the original for analytics
      // (measures tap-vs-type adoption).
      const rawMessageType = message.type;
      let messageType = message.type;
      let interactiveText = null;
      if (messageType === 'interactive' || messageType === 'button') {
        interactiveText = extractInteractiveText(message);
        if (interactiveText) {
          messageType = 'text';
        } else {
          // Interactive webhook with no usable payload — treat as noise.
          console.log(`[interactive] no_payload mid=${u} type=${rawMessageType}`);
          return new Response('OK', { status: 200 });
        }
      }

      if (SILENT_DROP_TYPES.has(messageType)) {
        return new Response('OK', { status: 200 });
      }

      // Dedup: Meta retries delivery if it doesn't get a 200 within ~20s.
      // A KV read here drops the duplicate before any DB or Claude work.
      // Write is AWAITED (closes the fast-retry double-process window) but
      // BEST-EFFORT: a KV write error must never abort the message — a
      // dropped reply is strictly worse than a rare duplicate.
      const dedupKey = `seen:${messageId}`;
      if (await env.KV.get(dedupKey)) {
        console.log(`[dedup] dropping duplicate mid=${u}`);
        return new Response('OK', { status: 200 });
      }
      try {
        await env.KV.put(dedupKey, '1', { expirationTtl: 86400 });
      } catch (e) {
        console.log(`[dedup] put_failed mid=${u} err=${e.message}`);
      }

      // -- Analytics: one event per handled message ---------------------------
      // `user` is hoisted so track() can read profile fields once Phase 1 has
      // loaded them; early-exit events before that simply carry nulls.
      // Fire-and-forget (ctx.waitUntil inside logEvent) — never adds latency.
      let user;
      let isNewUser = false;
      const track = (journey) => logEvent(env, ctx, phone, {
        journey,
        message_type: rawMessageType,
        // Cross-schema during the pivot: staging has religious_overlay /
        // overlay_strictness (community/strictness dropped), prod still has the
        // old columns (migration 005 not yet run there). Read new first, fall
        // back to old, so events populate correctly in BOTH environments.
        overlay: user?.religious_overlay ?? user?.community ?? null,
        base_diet: user?.base_diet ?? null,
        acquired_via: user?.acquired_via ?? null,
        strictness_set: user ? !!(user.overlay_strictness ?? user.strictness) : null,
        is_new_user: isNewUser,
      });

      if (!['text', 'image', 'location'].includes(messageType)) {
        track('unsupported_media');
        await sendMessage(
          phone,
          'I can only read text messages and food label photos. Please send a text question or a photo of a label.',
          env
        );
        return new Response('OK', { status: 200 });
      }

      // -- Scale brakes: parallel KV reads ----------------------------------
      // All three checks read independent keys — fire together to save ~2 RTTs.
      const today = new Date().toISOString().slice(0, 10);
      const [throttled, rlRaw, spendRaw] = await Promise.all([
        env.KV.get('mode:throttled'),                      // manual kill switch
        env.KV.get(`ratelimit:${phone}:${today}`),         // per-user daily cap
        env.KV.get(`spend:${today}`),                      // global spend ceiling
      ]);

      // Flip with: KV put mode:throttled = "1". Existing users keep working;
      // new users get a hold message. Clears instantly on KV delete, no deploy.
      if (throttled) {
        const existing = await getUser(phone, env);
        if (!existing) {
          track('throttled');
          await sendMessage(phone, `We're experiencing high demand right now 🙏🏾 Please try again tomorrow.`, env);
          return new Response('OK', { status: 200 });
        }
      }

      // -- Per-user daily rate limit -----------------------------------------
      const count = parseInt(rlRaw || '0', 10);
      if (count >= 200) {
        track('rate_limited');
        await sendMessage(phone, `You've hit today's limit 🙏🏾 Back tomorrow.`, env);
        return new Response('OK', { status: 200 });
      }
      await env.KV.put(`ratelimit:${phone}:${today}`, String(count + 1), { expirationTtl: 86400 });

      // -- Global daily spend ceiling (soft) ---------------------------------
      // KV has no atomic increment, so concurrent requests can undercount.
      // Thresholds are set conservatively; Anthropic billing alert is the real backstop.
      const spend = parseFloat(spendRaw || '0');
      if (spend >= 8) {
        if (messageType === 'image') {
          track('spend_capped');
          await sendMessage(phone, `We're at capacity for image scans today 🙏🏾 Text questions still work.`, env);
          return new Response('OK', { status: 200 });
        }
        if (spend >= 10) {
          track('spend_capped');
          await sendMessage(phone, `We're at capacity today 🙏🏾 Please try again tomorrow.`, env);
          return new Response('OK', { status: 200 });
        }
      }
      
      let text = interactiveText ?? (message.text?.body || message.image?.caption || '');
      const t0 = Date.now();

      if (messageType === 'image') {
        // Fire-and-forget: we want this to send before awaiting Phase 1 I/O,
        // so it's intentionally not awaited. ctx.waitUntil not needed — the
        // Worker stays alive for the main await chain that follows.
        void sendMessage(phone, 'Reviewing your request... 🔍', env);
      }

      // -- Classify early (sync) so Phase 1 can skip fetchPendingAction ------
      // Fresh journeys (sunset, restaurant, tithi, etc.) always win over any
      // pending — no need to pay for a Supabase read to confirm it. Only
      // food-classified messages (potential bare replies) need fresh pending.
      // Location pins always need fresh pending (may be resuming a city ask).
      const isLocationMessage = messageType === 'location';
      const rbIntent = isLocationMessage
        ? { journey: 'city_update', params: {}, prompt_blocks: [] }
        : classify(text, messageType === 'image');
      const needsFreshPending = isLocationMessage || rbIntent.journey === 'food';

      // -- Phase 1: Parallel I/O ---------------------------------------------
      const imagePromise = messageType === 'image'
        ? getImageAsBase64(message.image.id, message.image.mime_type, env)
        : null;

      // Reaction is fire-and-forget — result is never used. Registered with
      // ctx.waitUntil so it survives any fast-exit path added in future.
      // Image scans get 🔍 (P1-27, "reviewing" signal) instead of the default
      // 🙏🏾 — the label-scan Claude call is the slowest path in the app.
      ctx.waitUntil(sendReaction(phone, messageId, env, messageType === 'image' ? '🔍' : undefined));

      let calendarEvents, freshPending, freshProfile;
      [user, calendarEvents, freshPending, freshProfile] = await Promise.all([
        getUser(phone, env),
        getCalendarCached(env),
        needsFreshPending
          ? fetchPendingAction(phone, env)
          : Promise.resolve(null),  // null = skipped; undefined = fetch error
        fetchProfile(phone, env),
      ]);

      // Reconcile Supabase vs KV:
      //   undefined         → fetch error; keep KV value as-is
      //   null              → fetch was skipped (fresh journey); clear stale KV pending
      //   { exists: false } → ghost user: Supabase row was deleted but KV still has stale data
      //   { exists: true }  → normal: override KV pending_action with always-fresh Supabase value
      if (freshPending === undefined) {
        // fetch errored — keep whatever KV has
      } else if (freshPending === null) {
        // Fresh journey — fetchPendingAction was skipped. Clear any stale pending
        // so it can't intercept a future bare reply on a different turn.
        // MUST be await (not ctx.waitUntil): the journey handler may write new
        // pending synchronously right after this; an async clear would race and
        // wipe the freshly-stored pending on the Supabase side.
        if (user?.pending_action) {
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
        }
      } else if (freshPending && !freshPending.exists) {
        if (user) {
          // Ghost user: KV had stale data but Supabase row is gone — evict and re-create
          console.log(`[db] ghost_user phone detected — clearing KV and re-creating`);
          try { await env.KV.delete(`user:${phone}`); } catch {}
          user = null; // falls into new-user creation below
        }
        // else: genuinely new user — user is already null, nothing to evict
      } else if (freshPending && freshPending.exists && user) {
        user.pending_action = freshPending.pending_action;
      }

      // Always overwrite KV profile fields with fresh Supabase values.
      // KV eventual consistency means profile changes (strictness, city, etc.)
      // can take up to 60s to propagate across edge PoPs — this guarantees
      // freshness. Applies both legacy and pivot profile fields (whichever the
      // env's schema has); each is only set when actually present so a missing
      // column never clobbers a live in-memory value with undefined.
      if (freshProfile && freshProfile.exists && user) {
        const PROFILE_FIELDS = [
          'strictness', 'community', 'city', 'language',
          'religious_overlay', 'overlay_strictness', 'base_diet',
          'confirmed_profiles', 'restricted_ingredients', 'ingredient_overrides',
        ];
        for (const f of PROFILE_FIELDS) {
          if (freshProfile[f] !== undefined) user[f] = freshProfile[f];
        }
        // When the legacy columns are GONE from the schema (staging dropped
        // community/strictness in migration 007) but the pivot columns exist,
        // a select=* refresh can't overwrite a STALE cached community/strictness
        // (there's no column to return) — so it would poison effectiveRestrictions
        // via its legacy fallback. Detect the drop by key ABSENCE in the fresh
        // row and clear the stale copies; normalizeUserProfile re-derives them
        // from the pivot columns. On prod (columns present) this never fires.
        if (!('community' in freshProfile) && ('religious_overlay' in freshProfile)) {
          delete user.community;
          delete user.strictness;
        }
      }

      // Back-fill legacy community/strictness from the pivot columns when the
      // old ones were dropped (staging), so every legacy read site keeps working.
      normalizeUserProfile(user);

      console.log(`[perf] phase1_parallel=${Date.now() - t0}ms type=${messageType}`);

      // -- DB error: distinguish "Supabase failed" from "genuinely new user" --
      // getUser returns undefined on an HTTP error (not just missing row).
      // Treating that as a new user would send a welcome message to an active user.
      if (user === undefined) {
        console.log(`[db] getUser returned undefined (fetch error) — aborting`);
        await sendMessage(phone, 'Something went wrong on my end — please try again in a moment 🙏🏾', env);
        return new Response('OK', { status: 200 });
      }

      // Stamp the last inbound time for every existing user. The reminder cron
      // uses this to gate sends to the open 24h WhatsApp session window — a
      // reminder must never fire into a closed session (paid template territory).
      // Deferred + field-scoped PATCH, so it can't clobber concurrent
      // history/pending writes. New users get stamped on their next message.
      if (user) {
        ctx.waitUntil(updateUser(phone, { last_message_at: new Date().toISOString() }, env));
      }

      // -- New user creation + welcome ---------------------------------------
      if (!user) {
        isNewUser = true;
        // No religious_overlay on signup — a fresh user starts in disclosure
        // mode (base_diet defaults to 'vegetarian' in the DB, confirmed_profiles
        // stays empty) per the pivot's actual design: first scan discloses,
        // then the post-first-scan diet ask (P1-39) asks what they follow.
        // Previously defaulted every new signup straight to religious_overlay
        // = 'jain' (a leftover from the pre-pivot Jain-only product), which
        // silently routed every new user onto the legacy Jain engine and made
        // the new engine / diet-ask / category-ask unreachable via normal
        // organic signup — found via live prod testing (2026-07-22).
        // P1-54: a campaign/org slug when the wa.me link's prefilled text
        // carries one (deriveAcquiredVia); otherwise omit the field
        // entirely and let the users table default ('organic') apply.
        const acquiredVia = messageType === 'text' ? deriveAcquiredVia(text) : null;
        user = await createUser(phone, {
          timezone: defaultTimezoneFromPhone(phone),
          ...(acquiredVia ? { acquired_via: acquiredVia } : {}),
        }, env);
        if (user) normalizeUserProfile(user);
        const menu = getCapabilitiesMenu();
        await sendList(phone, menu.body, menu.buttonLabel, menu.rows, env, getWelcomeMessage());

        const isJustGreeting = messageType === 'text' && (
          isBareGreeting(text) || isHelpRequest(text)
        );
        if (isJustGreeting) {
          track('greeting');
          return new Response('OK', { status: 200 });
        }
        // createUser failed (DB error) — welcome was sent, stop here.
        // Don't fall through with user=undefined or everything crashes.
        if (!user) {
          console.log(`[db] createUser returned falsy — aborting request after welcome`);
          return new Response('OK', { status: 200 });
        }
        // Fall through — answer the question too
      }

      // -- Keyword commands: delete flow, reminders keywords, help/greeting,
      // details (src/commands.js) ---------------------------------------
      if (await handleCommand(phone, text, messageType, user, env, track, ctx)) {
        return new Response('OK', { status: 200 });
      }

      // -- Location pin ----------------------------------------------------------
      // Routed before text dispatch. Picks up any in-flight city ask (pending)
      // and resumes it; cold pins save location as a city_update.
      if (isLocationMessage) {
        track('location_pin');
        const lat = message.location?.latitude;
        const lng = message.location?.longitude;
        if (lat != null && lng != null) {
          const locPending = readPending(user.pending_action);
          const pendingJourney = locPending?.intent?.journey;
          const isCityPending = locPending && (locPending.need === 'city' || locPending.need === 'city_pick');
          const journeyName = (isCityPending && CITY_JOURNEY_NAMES.has(pendingJourney))
            ? pendingJourney
            : 'city_update';
          const locIntent = {
            journey: journeyName,
            params: { locationPin: { lat, lng }, original_text: 'Shared location' },
            prompt_blocks: journeyName === 'restaurant' ? ['restaurant']
              : (journeyName === 'sunset' || journeyName === 'tithi') ? ['calendar']
              : [],
          };
          if (journeyName === 'sunset') {
            await handleRebuildSunset(phone, '', user, locIntent, env);
          } else if (journeyName === 'restaurant') {
            await handleRebuildRestaurant(phone, '', user, locIntent, env);
          } else if (journeyName === 'tithi') {
            await handleRebuildTithi(phone, '', user, locIntent, env);
          } else {
            await handleCityUpdate(phone, '', user, locIntent, env);
          }
        }
        return new Response('OK', { status: 200 });
      }

      // One event per dispatched message (text AND image — images fall through
      // to the food catch-all below). Early exits above logged their own names;
      // this logs the classified intent, which is what retention analysis needs.
      track(rbIntent.journey);

      // -- REBUILD: classify → journey handlers ----------------------------------
      if (messageType === 'text') {
        if (rebuildSunsetClaims(user, rbIntent, text)) {
          const handled = await handleRebuildSunset(phone, text, user, rbIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        if (rebuildRestaurantClaims(user, rbIntent, text)) {
          const handled = await handleRebuildRestaurant(phone, text, user, rbIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        // -- City update: "my city is X", "I live in X" etc. ----------------
        if (cityUpdateClaims(user, rbIntent, text)) {
          const handled = await handleCityUpdate(phone, text, user, rbIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        // -- Profile update: "make me strict", "I'm BAPS", 1/2/3 reply ------
        if (profileUpdateClaims(user, rbIntent, text)) {
          const handled = await handleProfileUpdate(phone, text, user, rbIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        // -- Account deletion: "delete my account", "remove me", "opt out" etc.
        // Classify sets journey='account' for these phrases. Handle here so
        // they never reach handleRebuildFood (which would append strictness ask).
        // BUG FIX: this used to arm the same delete_confirm pending but ask the
        // user to reply "delete me" — while the confirm check above (line ~404)
        // only ever accepts "YES". A user following those exact instructions
        // got silently "Deletion cancelled" instead of deleted. Reuse the SAME
        // button-based flow as the bare "delete me" keyword below so there is
        // only one confirm mechanism (YES/Cancel buttons) for both entry points.
        if (rbIntent.journey === 'account') {
          await armDeleteConfirmation(phone, env);
          return new Response('OK', { status: 200 });
        }

        // Parse pending once — used by all followup handlers below.
        // Handlers that clear pending also set user.pending_action = null so
        // subsequent checks in this same request see the updated value.
        const pending = readPending(user.pending_action);
        const trimmed = text.trim();
        const isShortAffirmative = (maxLen) =>
          /^(yes|yea|yeah|yep|sure|ok|okay|please|sounds good)\b/i.test(trimmed) &&
          trimmed.length < maxLen;

        // -- Diet picklist reply (P1-39, F4) -----------------------------------
        // Row ids are the typed tokens ('1'..'9'), same convention as
        // fast_pick. An unrecognized reply falls through unhandled — the
        // generic stale-pending clear further down picks it up, and the
        // message routes normally (the ask never blocks the conversation).
        if (pending?.need === 'diet_pick') {
          const norm = trimmed.toLowerCase();
          if (norm === '9' || /^skip/.test(norm)) {
            await updateUser(phone, { pending_action: null }, env);
            user.pending_action = null;
            await sendMessage(phone, "No worries — I'll keep learning as you scan 🙏🏾", env);
            logAsk(env, ctx, phone, 'diet_pick', 'declined');
            return new Response('OK', { status: 200 });
          }
          const pick = /^[1-8]$/.test(norm) ? DIET_PICK_MAP[norm] : null;
          if (pick) {
            // Fold the strictness-chain pending (if any) into THIS write, so a
            // Jain/Swaminarayan pick is one updateUser, not a pending:null write
            // immediately overwritten by a second one.
            const chain = strictnessChainFor(pick.religious_overlay);
            const fields = { pending_action: chain ? chain.rec : null, base_diet: pick.base_diet };
            if (pick.religious_overlay) {
              fields.religious_overlay = pick.religious_overlay;
            } else {
              // Base-diet-only picks (Vegetarian/Eggetarian/Vegan/Non-vegetarian)
              // set no overlay, and base_diet ALONE never signals confirmation to
              // effectiveRestrictions (its DB default is 'vegetarian' for every
              // user, picked or not) -- push into confirmed_profiles so the
              // hasConfirmation gate actually fires and this user leaves
              // disclosure mode. Safe to overwrite (not append): this is the
              // user's first-ever confirmation, so confirmed_profiles is empty
              // going in. Restriction EXPANSION still comes from base_diet's own
              // mapping; this array entry is purely the confirmation marker.
              fields.confirmed_profiles = [pick.base_diet];
            }
            await updateUser(phone, fields, env);
            user.pending_action = chain ? chain.rec : null;
            // Every pick is a template, not a cage — the confirmation teaches
            // customization in the same breath (BUSINESS_PLAN §4.5).
            const customizeLine = pick.religious_overlay
              ? `If your family's practice differs — like eating potatoes — just tell me and I'll remember.`
              : `If anything's different for you, just tell me and I'll remember.`;
            await sendMessage(
              phone,
              `Got it — you're set as ${pick.label}. From now on I'll check labels against that automatically. ${customizeLine}`,
              env
            );
            if (chain) await sendStrictnessButtons(phone, chain.community, env);
            logAsk(env, ctx, phone, 'diet_pick', 'accepted');
            // Pantry Check invite (P1-55, F5) — the activation mission,
            // fired once right after the diet pick. Skippable and silent-
            // failing: if they never send another photo, nothing chases
            // them (no reminder, no re-invite — pantry_check_started_at
            // is a one-time marker, same posture as diet_ask_sent_at).
            await updateUser(phone, { pantry_check_started_at: new Date().toISOString(), pantry_check_count: 0 }, env);
            await sendMessage(phone, PANTRY_CHECK_INVITE, env);
            return new Response('OK', { status: 200 });
          }
        }

        // -- Category ask reply (P1-40/41/43, F4) ------------------------------
        // Row ids are the typed tokens ('1'..N, matching pending.choices order),
        // same convention as diet_pick. An unrecognized reply falls through
        // unhandled — the ask never blocks the conversation.
        if (pending?.need === 'category_pick') {
          const norm = trimmed.toLowerCase();
          const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
          const label = idx >= 0 ? pending.choices[idx] : null;
          const action = label ? resolveCategoryPick(pending.categoryId, label) : null;
          if (action) {
            user.pending_action = null;
            if (action.decline) {
              const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
              await updateUser(phone, {
                pending_action: null,
                declined_asks: [...new Set([...declined, pending.categoryId])],
              }, env);
              await sendMessage(phone, `Got it — I'll leave that alone and just flag the specific ingredients 🙏🏾`, env);
              logAsk(env, ctx, phone, 'category_pick', 'declined');
              return new Response('OK', { status: 200 });
            }
            const chain = strictnessChainFor(action.religious_overlay);
            const fields = { pending_action: chain ? chain.rec : null };
            if (action.base_diet) fields.base_diet = action.base_diet;
            if (action.religious_overlay) fields.religious_overlay = action.religious_overlay;
            if (action.confirmed_profiles?.length) {
              const existing = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
              fields.confirmed_profiles = [...new Set([...existing, ...action.confirmed_profiles])];
            }
            if (action.restricted_ingredient_tag) {
              const existing = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
              fields.restricted_ingredients = [
                ...existing,
                { tag: action.restricted_ingredient_tag, source: 'category_ask', confirmed_at: new Date().toISOString() },
              ];
            }
            await updateUser(phone, fields, env);
            await sendMessage(
              phone,
              `Got it — I'll check labels for that from now on. If anything's different for you, just tell me and I'll remember.`,
              env
            );
            if (chain) await sendStrictnessButtons(phone, chain.community, env);
            logAsk(env, ctx, phone, 'category_pick', 'accepted');
            return new Response('OK', { status: 200 });
          }
        }

        // -- Variance-point ask reply (P1-46, Jain migration Phase 2/4) --------
        // Fixed buttons ('avoid'/'fine'), no choices array to resolve against —
        // simpler than category_pick since there's only ever the one tag this
        // pending record was armed for.
        if (pending?.need === 'variance_pick') {
          const norm = trimmed.toLowerCase();
          if (norm === 'avoid' || norm === 'fine') {
            const tag = pending.tag;
            user.pending_action = null;
            if (norm === 'avoid') {
              const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
              await updateUser(phone, {
                pending_action: null,
                declined_asks: [...new Set([...declined, tag])],
              }, env);
              await sendMessage(phone, `Got it — I'll flag that for you 🙏🏾`, env);
            } else {
              const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
              await updateUser(phone, {
                pending_action: null,
                ingredient_overrides: [...existing.filter((o) => o?.tag !== tag), {
                  tag, action: 'allow', source: 'variance_ask', confirmed_at: new Date().toISOString(),
                }],
              }, env);
              await sendMessage(phone, `Got it — I won't flag that for you anymore. If that ever changes, just tell me 🙏🏾`, env);
            }
            return new Response('OK', { status: 200 });
          }
        }

        // -- Jain self-serve customize-picker reply (fast-follow) ----------------
        // Numbered tap resolves against pending.choices (tag ids in row order) —
        // same discipline as category_pick, not a freshly recomputed list, so a
        // mid-flight watchlist.js change can't shift what a stale pending record
        // thinks was offered. Toggles the tapped tag's override and re-shows the
        // updated picker so multiple ingredients can be changed in one sitting
        // without re-typing the trigger phrase each time.
        if (pending?.need === 'jain_customize_pick') {
          const norm = trimmed.toLowerCase();
          const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
          const tag = idx >= 0 ? pending.choices[idx] : null;
          if (tag) {
            const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
            const currentlyAllowed = existing.some((o) => o?.tag === tag && o?.action === 'allow');
            const updatedOverrides = currentlyAllowed
              ? existing.filter((o) => o?.tag !== tag)
              : [...existing.filter((o) => o?.tag !== tag), {
                  tag, action: 'allow', source: 'self_serve', confirmed_at: new Date().toISOString(),
                }];
            // Mirrors the row's own action verb ("Tap to allow"/"Tap to
            // avoid") so the confirmation doesn't switch framing mid-flow —
            // caught live on staging: "Tap to allow" followed by "I won't
            // flag that for you anymore" read as mismatched phrasing.
            const confirmLine = currentlyAllowed
              ? `Got it — I'll go back to avoiding that for you 🙏🏾`
              : `Got it — I'll allow that for you from now on 🙏🏾`;
            // Spread the real user so overlayCategoryFor (inside
            // buildOverlayCustomizePicker) can still resolve religious_overlay/
            // community — only ingredient_overrides needs the just-toggled value.
            const { body, buttonLabel, rows, tags } = buildOverlayCustomizePicker({ ...user, ingredient_overrides: updatedOverrides });
            const rec = serializePending({ need: 'jain_customize_pick', intent: pending.intent, choices: tags });
            await updateUser(phone, {
              ingredient_overrides: updatedOverrides,
              pending_action: rec || null,
            }, env);
            await sendMessage(phone, confirmLine, env);
            if (rec) {
              await sendList(phone, body, buttonLabel, rows, env, `${body}\n\n${rows.map((r) => `${r.id} — ${r.title} (${r.description})`).join('\n')}`);
            }
            return new Response('OK', { status: 200 });
          }
        }

        // -- Food followup: Claude ended with a question or numbered menu --------
        // Clear pending and fall through — Claude sees its own question/menu in
        // history and responds naturally. Track that we cleared it so the
        // orphaned-bare-number guard below doesn't intercept a numbered menu reply.
        let hadFoodFollowup = false;
        if (pending?.need === 'food_followup') {
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
          hadFoodFollowup = true;
        }

        // -- Tithi food followup: user replied after a tithi response ended with a question --
        if (pending?.need === 'tithi_food_followup') {
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
          hadFoodFollowup = true;
        }

        // -- Tithi followup: user said "yes" after sunset offered a fast check --
        if (pending?.need === 'tithi_followup' && (isShortAffirmative(20) || trimmed === '1')) {
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
          const tithiIntent = {
            journey: 'tithi',
            params: { original_text: 'Is today a fast day?' },
            prompt_blocks: ['calendar'],
          };
          const handled = await handleRebuildTithi(phone, text, user, tithiIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        // -- Reminder confirm: user replied after a sunset/sunrise offer ------
        // "yes" → commit the precomputed reminder to the queue. Anything else →
        // drop the offer and let the message route normally (fall through).
        if (pending?.need === 'reminder_confirm') {
          if (isShortAffirmative(20)) {
            await commitReminder(phone, user, pending.reminder, env);
            await sendMessage(phone, confirmText(pending.reminder), env);
            return new Response('OK', { status: 200 });
          }
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
        }

        // -- Tithi / calendar -------------------------------------------------
        if (tithiClaims(user, rbIntent, text)) {
          const handled = await handleRebuildTithi(phone, text, user, rbIntent, env);
          if (handled) return new Response('OK', { status: 200 });
        }

        // Fallback router: classify defaulted to food with no real food signal
        // → ambiguous message. Ask Haiku for the journey + city, then re-route.
        // Guard: skip if a city-need is pending — the reply is almost certainly
        // a city answer; sending to Haiku would hijack it.
        const currentPending = readPending(user.pending_action);
        const pendingNeedsCity = currentPending?.need === 'city' || currentPending?.need === 'city_pick';
        const ambiguous = rbIntent.journey === 'food'
          && !rbIntent.params.food_text
          && !rbIntent.params.has_image
          && text.trim().length >= 10
          && !isShortAffirmative(40)
          && !pendingNeedsCity;
        if (ambiguous) {
          const r = await routeFallback(text, env);
          if (r && (r.journey === 'restaurant' || r.journey === 'sunset')) {
            const routed = {
              journey: r.journey,
              params: r.city ? { city_raw: r.city } : {},
              prompt_blocks: r.journey === 'sunset' ? ['calendar'] : ['restaurant'],
            };
            const handled = r.journey === 'sunset'
              ? await handleRebuildSunset(phone, text, user, routed, env)
              : await handleRebuildRestaurant(phone, text, user, routed, env);
            if (handled) return new Response('OK', { status: 200 });
          }
        }

        // -- Code-driven fasting (flat menu; option 9+ → prompt) -----------
        const fastPending = readPending(user.pending_action);
        const reply = text.trim();

        // Upvas type pick: user was asked Chovihar or Tivihar and replied.
        // Anchored at ^ so "can I have dal during tivihar?" doesn't match.
        if (fastPending && fastPending.need === 'upvas_pick') {
          const norm = reply.toLowerCase().trim();
          const isChovihar = /^(1|chovihar|chauvihar)\b/i.test(norm);
          const isTivihar  = /^(2|tivihar)\b/i.test(norm);
          if (isChovihar || isTivihar) {
            await updateUser(phone, { pending_action: null }, env);
            await sendMessage(phone, rulesFor(isChovihar ? 'upvas_chovihar' : 'upvas_tivihar'), env);
            return new Response('OK', { status: 200 });
          }
          // Unrecognised reply — clear pending and fall through to normal routing
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
        }

        if (fastPending && fastPending.need === 'fast_pick') {
          if (/^[1-8]$/.test(reply)) {
            const rules = rulesForNumber(parseInt(reply, 10));
            if (rules) {
              await updateUser(phone, { pending_action: null }, env);
              await sendMessage(phone, rules, env);
              return new Response('OK', { status: 200 });
            }
          }
          if (rbIntent.params.fast_term && rbIntent.params.fast_term !== 'pachkhan_general') {
            const ft = rbIntent.params.fast_term;
            // If the user also mentioned a specific food (food_text), this is a
            // verdict question ("can I eat rice during ekasan?") not a rules request.
            // Clear fast_pick and fall through to Claude for a proper verdict.
            if (rbIntent.params.food_text) {
              await updateUser(phone, { pending_action: null }, env);
              user.pending_action = null;
              // fall through to handleRebuildFood
            } else if (ft === 'upvas') {
              // Bare upvas from inside the fast menu → ask sub-type
              const rec = serializePending({ need: 'upvas_pick', intent: rbIntent });
              await updateUser(phone, { pending_action: rec }, env);
              await sendButtons(phone, UPVAS_MENU_BUTTONS.body, UPVAS_MENU_BUTTONS.buttons, env);
              return new Response('OK', { status: 200 });
            } else {
              const rules = rulesFor(ft);
              if (rules) {
                await updateUser(phone, { pending_action: null }, env);
                await sendMessage(phone, rules, env);
                return new Response('OK', { status: 200 });
              }
            }
          }
        }

        if (rbIntent.params.fast_term) {
          const ft = rbIntent.params.fast_term;
          // If a specific food was named ("can I have potatoes during ekasan?"),
          // the user wants a Claude verdict — skip all code-driven rule shortcuts
          // and fall through to handleRebuildFood.
          const wantsVerdict = !!rbIntent.params.food_text;
          if (!wantsVerdict) {
            if (ft === 'pachkhan_general') {
              const rec = serializePending({ need: 'fast_pick', intent: rbIntent });
              await updateUser(phone, { pending_action: rec }, env);
              await sendList(phone, FAST_MENU_LIST.body, FAST_MENU_LIST.buttonLabel, FAST_MENU_LIST.rows, env, FAST_MENU_LIST.fallbackText);
              return new Response('OK', { status: 200 });
            }
            // Bare "upvas" with no specific food → ask sub-type
            if (ft === 'upvas') {
              const rec = serializePending({ need: 'upvas_pick', intent: rbIntent });
              await updateUser(phone, { pending_action: rec }, env);
              await sendButtons(phone, UPVAS_MENU_BUTTONS.body, UPVAS_MENU_BUTTONS.buttons, env);
              return new Response('OK', { status: 200 });
            }
            const rules = rulesFor(ft);
            if (rules) {
              // If the user asked an open-ended food question ("what can I eat
              // during X?"), teach them how to get a per-food verdict too —
              // saves a confused follow-up message.
              const openEndedFood = /\b(what (can|should|am i allowed to) (i )?(eat|have|drink)|what'?s allowed|what foods?|which foods?|what to eat)\b/i;
              const prefix = openEndedFood.test(text)
                ? `Here are the ${ft} rules. To check a specific food, just ask — e.g. *"can I have dal during ${ft}?"* 🙏🏾\n\n`
                : '';
              await sendMessage(phone, prefix + rules, env);
              return new Response('OK', { status: 200 });
            }
          }
        }

        // -- Clear stale pending ----------------------------------------------
        // Reaching here means no journey claimed this turn → user moved on.
        const stalePending = readPending(user.pending_action);
        if (stalePending) {
          // City-pick/city pending must NEVER be silently destroyed — the user is
          // mid-selection and their next reply needs the pending to resolve.
          // If their message wasn't bare enough for isBareReply, nudge them back.
          if (stalePending.need === 'city_pick' || stalePending.need === 'city') {
            const max = stalePending.choices?.length || 0;
            const msg = max > 0
              ? `Please reply with a number (1–${max}) or type the city name 🙏🏾`
              : `Please type the city name 🙏🏾`;
            await sendMessage(phone, msg, env);
            return new Response('OK', { status: 200 });
          }
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
        }

        // -- Orphaned bare affirmative / negative --------------------------------
        // "yes", "ok", "no", etc. with no pending context would reach Claude,
        // which can hallucinate a reply using stale history (e.g. re-echoing a
        // strictness question or re-confirming a cancelled reminder).
        // Exception: hadFoodFollowup = true means Claude asked a question last
        // turn; the reply is a valid continuation of that conversation.
        const isShortNegative = (maxLen) =>
          /^(no|nope|nah|never|not now|not yet)[.!?]*$/i.test(trimmed) && trimmed.length < maxLen;
        if ((isShortAffirmative(20) || isShortNegative(20)) && !hadFoodFollowup && messageType === 'text') {
          await sendMessage(phone, `What can I help you with? 🙏🏾`, env);
          return new Response('OK', { status: 200 });
        }

        // -- Orphaned bare number ---------------------------------------------
        // User typed "1", "2", etc. but no pending matched (e.g. picker expired
        // after a long gap). Sending to Claude gives a confusing generic reply.
        // Exception: skip if food_followup was just cleared — the number is a
        // valid reply to a numbered menu Claude generated last turn.
        if (/^[1-9]$/.test(text.trim()) && messageType === 'text' && !hadFoodFollowup) {
          await sendMessage(phone, `What would you like help with? 🙏🏾`, env);
          return new Response('OK', { status: 200 });
        }
      }

      // -- Food / image catch-all --------------------------------------------
      await handleRebuildFood(phone, text, user, rbIntent, env, {
        messageType, imagePromise, calendarEvents, t0, ctx,
      });
      return new Response('OK', { status: 200 });

    } catch (err) {
      console.log('Main handler error:', err.message, err.stack);
      if (debugPhone) {
        const msg = env.DEBUG === 'true'
          ? `⚠️ Error: ${err.message}\n${(err.stack || '').slice(0, 500)}`
          : 'Something went wrong on my end — please try again in a moment 🙏🏾';
        try { await sendMessage(debugPhone, msg, env); } catch {}
      }
      return new Response('OK', { status: 200 });
    }
  }
};
