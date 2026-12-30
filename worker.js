// Gut Checked v2.5
// ============================================
// worker.js — Main Cloudflare Worker handler
// location.js now used only by rebuild-restaurant.js
// ============================================
import { classify, looksLikeIngredientList } from './src/classify.js';
import { readPending, serializePending } from './src/pending.js';
import { rulesFor, resolveFastReply, FAST_MENU_LIST, UPVAS_MENU_BUTTONS } from './src/fasting-rules.js';
import { handleRebuildSunset, rebuildSunsetClaims } from './src/rebuild-sunset.js';
import { handleRebuildRestaurant, rebuildRestaurantClaims } from './src/rebuild-restaurant.js';
import { handleCityUpdate, cityUpdateClaims } from './src/rebuild-city-update.js';
import { handleProfileUpdate, profileUpdateClaims } from './src/rebuild-profile-update.js';
import { handleRebuildTithi, tithiClaims } from './src/rebuild-tithi.js';
import { getUser, createUser, updateUser, fetchPendingAction, fetchProfile, PROFILE_SELECT_FIELDS } from './src/database.js';
import { routeFallback } from './src/route-fallback.js';
import { sendMessage, sendButtons, sendList, sendReaction, sendTypingIndicator, getImageAsBase64 } from './src/whatsapp.js';
import { handleRebuildFood } from './src/rebuild-food.js';
import { renderSwapSuggestion } from './src/verdict.js';
import { commitReminder, confirmText, dispatchDueReminders } from './src/reminders.js';
import { getWelcomeMessage, getCapabilitiesMenu } from './src/onboarding.js';
// getCalendarCached is no longer imported here — the calendar moved into
// handleRebuildFood, gated on the Jain overlay. getTodayAndUpcomingEvents is
// still used by the midnight cron below, which is what keeps that cache warm.
import { getTodayAndUpcomingEvents } from './src/calendar.js';
import { hashPhone, extractInteractiveText } from './src/utils.js';
import { logEvent } from './src/events.js';
import { handleCommand, isBareGreeting, isHelpRequest, presentProfileView, presentAddAllergyPrompt } from './src/commands.js';
import { resolvePending, armDeleteConfirmation, armResetConfirmation, armClearAllergiesConfirmation, presentRemovableRulesPicker, EARLY_NEEDS, PROFILE_ASK_NEEDS } from './src/pending-registry.js';
import { routeProfileFallback } from './src/route-profile-fallback.js';
import { deriveAcquiredVia } from './src/acquisition.js';
import { handleSelectPage, handleSelectApi } from './src/select-route.js';
import { purgeExpiredSessions } from './src/select-session.js';
import { purgeExpiredWhySnapshots } from './src/why-snapshot.js';
import { purgeExpiredRuleUndos } from './src/rule-undo.js';
import { purgeExpiredPendingPhotos } from './src/pending-photo.js';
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

    // Every 15 min — purge select-form sessions past expires_at + 7 days
    // (PRD-select-form.md §9.5). Independent of the reminder lock below: this
    // has no read-modify-write hazard (a DELETE ... WHERE is naturally safe
    // under overlapping runs), so it doesn't need one.
    if (event.cron === '*/15 * * * *') {
      try {
        await purgeExpiredSessions(env);
      } catch (err) {
        console.log('[select-session] purge cron error:', err.message);
      }
      // Per-scan "why"/"Explain more" snapshots (why-snapshot.js) — same
      // shape as the select-session purge just above, rows past their own
      // expires_at (24h from the scan, not 7 days like select-sessions).
      try {
        await purgeExpiredWhySnapshots(env);
      } catch (err) {
        console.log('[why] purge cron error:', err.message);
      }
      // Per-removal "Undo" rows (rule-undo.js) — same purge, rows past their
      // own expires_at (15 min from the removal).
      try {
        await purgeExpiredRuleUndos(env);
      } catch (err) {
        console.log('[undo] purge cron error:', err.message);
      }
      // Per-phone pending-photo rows (pending-photo.js) — same purge, rows
      // past their own expires_at (10 min from the ask).
      try {
        await purgeExpiredPendingPhotos(env);
      } catch (err) {
        console.log('[pending_photo] purge cron error:', err.message);
      }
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
    const url = new URL(req.url);

    // The select form (PRD-select-form.md) — the ONE other HTTP surface this
    // worker has ever had besides the WhatsApp webhook below. Routed on path
    // before any webhook logic runs, since neither the webhook's GET
    // (verify challenge) nor its POST (message body) ever target this path.
    if (url.pathname === '/select') {
      if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      return handleSelectPage(req, url, env);
    }
    if (url.pathname === '/api/select') {
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return handleSelectApi(req, env, ctx);
    }

    if (req.method === 'GET') {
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
        overlay: user?.religious_overlay ?? null,
        base_diet: user?.base_diet ?? null,
        acquired_via: user?.acquired_via ?? null,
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
          await sendMessage(phone, `We're experiencing high demand right now. Please try again tomorrow.`, env);
          return new Response('OK', { status: 200 });
        }
      }

      // -- Per-user daily rate limit -----------------------------------------
      const count = parseInt(rlRaw || '0', 10);
      if (count >= 200) {
        track('rate_limited');
        await sendMessage(phone, `You've hit today's limit. Back tomorrow.`, env);
        return new Response('OK', { status: 200 });
      }
      // Deferred, NOT awaited (perf review 2026-08-11): a KV write is ~10-30ms
      // on the critical path of every single message, and this counter is
      // already non-atomic — two concurrent messages read the same `count` and
      // both write count+1, so an undercount is baked into the design either
      // way. Losing one increment on a 200/day soft cap changes nothing; the
      // dedup put above stays awaited because that one closes a real
      // double-process window.
      ctx.waitUntil(env.KV.put(`ratelimit:${phone}:${today}`, String(count + 1), { expirationTtl: 86400 }));

      // -- Global daily spend ceiling (soft) ---------------------------------
      // KV has no atomic increment, so concurrent requests can undercount.
      // Thresholds are set conservatively; Anthropic billing alert is the real backstop.
      const spend = parseFloat(spendRaw || '0');
      if (spend >= 8) {
        if (messageType === 'image') {
          track('spend_capped');
          await sendMessage(phone, `We're at capacity for image scans today. Text questions still work.`, env);
          return new Response('OK', { status: 200 });
        }
        if (spend >= 10) {
          track('spend_capped');
          await sendMessage(phone, `We're at capacity today. Please try again tomorrow.`, env);
          return new Response('OK', { status: 200 });
        }
      }
      
      let text = interactiveText ?? (message.text?.body || message.image?.caption || '');
      const t0 = Date.now();

      if (messageType === 'image') {
        // Native WhatsApp typing indicator ("...") instead of a text message —
        // signals "reviewing" without a chat bubble (2026-07-25). Fire-and-
        // forget: we want this to send before awaiting Phase 1 I/O, so it's
        // intentionally not awaited. ctx.waitUntil not needed — the Worker
        // stays alive for the main await chain that follows.
        void sendTypingIndicator(phone, messageId, env);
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
      // TEST_IMAGE_HOOK (staging only) — accept the image bytes INLINE instead
      // of fetching them from Meta by media id.
      //
      // Why this exists: there is no local dev server, and getImageAsBase64
      // can only resolve a real WhatsApp media id, so the entire photo half of
      // docs/TEST_PLAN_SCAN.md (barcode decoding, partial panels, vision
      // consistency, the two-photo combine) could not be exercised without a
      // person holding a phone. With this, a local photo file can be replayed
      // through the REAL pipeline, repeatedly and deterministically.
      //
      // OFF IN PRODUCTION, declared explicitly as "false" in wrangler.toml's
      // top-level [vars] — same discipline as LOG_REPLIES and SWAP_ENABLED.
      // This is a deliberate hole in a webhook that has no signature check
      // (APP_SECRET is unset), so it must never be enabled against real users:
      // with it on, anyone who can POST to the worker can have it spend a
      // Claude vision call on bytes they supply. Staging is rate-limited by
      // the same per-user cap as everything else, which is the only reason
      // that is acceptable there.
      //
      // Absence means off. Nothing about the path below changes when the flag
      // is off — `test_base64` is simply ignored.
      const testBytes = env.TEST_IMAGE_HOOK === 'true' ? message.image?.test_base64 : null;
      if (testBytes) {
        console.log(`[test-hook] inline_image bytes=${testBytes.length} mid=${u}`);
      }
      const imagePromise = messageType === 'image'
        ? (testBytes
          ? Promise.resolve({ base64: testBytes, mimeType: message.image.mime_type || 'image/jpeg' })
          : getImageAsBase64(message.image.id, message.image.mime_type, env))
        : null;

      // Reaction is fire-and-forget — result is never used. Registered with
      // ctx.waitUntil so it survives any fast-exit path added in future.
      // Image scans get 🔍 (P1-27, "reviewing" signal) instead of the default
      // 🙏🏾 — the label-scan Claude call is the slowest path in the app.
      ctx.waitUntil(sendReaction(phone, messageId, env, messageType === 'image' ? '🔍' : undefined));

      // getCalendarCached was REMOVED from this Promise.all (2026-08-11). It
      // ran on every message from every user and had exactly one consumer:
      // handleRebuildFood, which discards it unless religious_overlay ===
      // 'jain' (see needsCalendar there). So a non-Jain user was waiting on a
      // fetch whose result was thrown away.
      //
      // On a KV miss that fetch is not free: getCalendarCached falls through
      // to a live ICS fetch with a 5s budget (calendar.js:53), and because it
      // sat in this Promise.all it gated EVERY message behind it. Caught live
      // on staging — "Calendar fetch error: The operation was aborted" against
      // phase1_parallel=5320ms, on a scan for a user with no overlay at all:
      // 5.3s of a 9.0s scan spent fetching data that was then discarded.
      //
      // It now loads inside handleRebuildFood, only when a Jain user actually
      // needs it. That is one serial KV read (~5ms, the daily cron keeps it
      // warm) for Jain users, and nothing at all for everyone else.
      let freshPending, freshProfile;
      [user, freshPending, freshProfile] = await Promise.all([
        getUser(phone, env),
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
      // KV eventual consistency means profile changes (city, overlay, etc.)
      // can take up to 60s to propagate across edge PoPs — this guarantees
      // freshness. Each field is only set when actually present in the fresh
      // row, so a genuinely missing column never clobbers a live in-memory
      // value with undefined.
      if (freshProfile && freshProfile.exists && user) {
        // The same list fetchProfile copies from (database.js) — one list, so
        // a verdict-deciding field can't be fetched fresh there and then
        // left stale here.
        for (const f of PROFILE_SELECT_FIELDS) {
          if (freshProfile[f] !== undefined) user[f] = freshProfile[f];
        }
      }

      console.log(`[perf] phase1_parallel=${Date.now() - t0}ms type=${messageType}`);

      // -- DB error: distinguish "Supabase failed" from "genuinely new user" --
      // getUser returns undefined on an HTTP error (not just missing row).
      // Treating that as a new user would send a welcome message to an active user.
      if (user === undefined) {
        console.log(`[db] getUser returned undefined (fetch error) — aborting`);
        await sendMessage(phone, 'Something went wrong on my end — please try again in a moment', env);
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

        // A fresh number's first message being a photo already IS the "magic
        // moment" (see onboarding.js) — sending the full capabilities list
        // ahead of the scan they just took is redundant and reads as clunky
        // (title text this is fixing, 2026-07-23). Skip the menu here; a
        // short identity line gets folded into the verdict itself
        // (handleRebuildFood, via context.isNewUser) instead.
        //
        // W3 (2026-08-24, docs/SPEC_UX_REMEDIATION_2026-08-24.md): the same
        // was true of a TEXT question and was never fixed — a new user whose
        // first message was a real question ("is paneer vegetarian?") got
        // the full menu AND their answer, as two separate sends, their
        // actual question buried under a menu they didn't ask for. A bare
        // greeting or "help" still gets the menu; anything else that carries
        // real text does not — same distinction the isJustGreeting check
        // just below already draws, reused here rather than re-derived.
        const isRealQuestion = messageType === 'text'
          && text.trim().length > 0
          && !isBareGreeting(text)
          && !isHelpRequest(text);
        if (messageType !== 'image' && !isRealQuestion) {
          const menu = getCapabilitiesMenu();
          await sendList(phone, menu.body, menu.buttonLabel, menu.rows, env, getWelcomeMessage());
        }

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

      // -- Pending replies owned by pending-registry.js (delete_confirm,
      // reset_confirm, remove_confirm, rule_remove_pick)
      // -- resolved BEFORE handleCommand's keyword checks, same position
      // these 5 needs resolved at before this refactor (commands.js's
      // handleCommand used to check each inline, at the very top of its own
      // body, before any keyword matching).
      const earlyPending = readPending(user.pending_action);
      if (await resolvePending({ phone, text, messageType, user, env, ctx, track, pending: earlyPending }, EARLY_NEEDS)) {
        return new Response('OK', { status: 200 });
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

        // -- Profile-building ask replies (diet_pick/category_pick/variance_pick/
        // ) — pending-registry.js (architecture review: this
        // used to be 4 hand-written inline blocks, ~190 lines, each re-deriving
        // its own norm/idx/tag parsing). Resolved HERE specifically (not
        // earlier, alongside EARLY_NEEDS) so a fresh classified intent like
        // "sunset in NYC" can still preempt a stale diet_pick pending exactly
        // as it could before this refactor — same position in the request,
        // same precedence, just one shared dispatch instead of four copies.
        if (await resolvePending({ phone, text, trimmed, messageType, user, env, ctx, track, pending }, PROFILE_ASK_NEEDS)) {
          return new Response('OK', { status: 200 });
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

        // -- Swap offer: user replied after a scan offered a swap suggestion --
        // "yes"/"swap" → send the exact swap the offer promised, as its OWN
        // message. Anything else → drop the offer and let the message route
        // normally (fall through) — same discipline as reminder_confirm above.
        if (pending?.need === 'swap_offer') {
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
          if (isShortAffirmative(20) || /^swap$/i.test(trimmed)) {
            await sendMessage(phone, renderSwapSuggestion(pending.swap), env);
            return new Response('OK', { status: 200 });
          }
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

          // Second-pass fallback: not sunset/restaurant either, but still
          // ambiguous — try the PROFILE-command router (route-profile-
          // fallback.js). Only reached when the first call found nothing,
          // so a message never costs two Haiku calls when one answers it.
          //
          // Dispatch table, not a bigger if/else chain: each action maps to
          // the EXACT function its matching regex (commands.js) would have
          // called — Claude only ever returns the label on the left; it
          // never executes anything, per that file's own header comment.
          // Keep this table's keys in sync with PROFILE_FALLBACK_ACTIONS.
          const pr = await routeProfileFallback(text, env);
          if (pr && pr.action !== 'none') {
            const dispatch = {
              profile_view: () => presentProfileView(phone, user, env),
              reset: () => armResetConfirmation(phone, env),
              clear_allergies: () => armClearAllergiesConfirmation(phone, user, env),
              rules_picker: () => presentRemovableRulesPicker(phone, user, env, ctx),
              diet_menu: () => handleProfileUpdate(phone, text, user, { journey: 'profile_update', params: { ask_level: true } }, env),
              add_allergy: () => presentAddAllergyPrompt(phone, env),
            };
            const fn = dispatch[pr.action];
            if (fn) {
              track(`profile_fallback_${pr.action}`);
              await fn();
              return new Response('OK', { status: 200 });
            }
          }
        }

        // -- Code-driven fasting (flat menu; option 9+ → prompt) -----------
        const fastPending = readPending(user.pending_action);
        const reply = text.trim();

        // Upvas type pick: user was asked Chovihar or Tivihar and replied.
        // Anchored at ^ so "can I have dal during tivihar?" doesn't match.
        if (fastPending && fastPending.need === 'upvas_pick') {
          // resolveFastReply, scoped to the two rows this question offered
          // (2026-07-27): row ids are fast names now, not digits, so a tap
          // and a typed name resolve identically. The scope matters — without
          // it, "ekasan" typed at the Upvas question would be answered with
          // Ekasan's rules for a question that never offered it.
          const picked = resolveFastReply(reply, ['upvas_chovihar', 'upvas_tivihar']);
          if (picked) {
            await updateUser(phone, { pending_action: null }, env);
            await sendMessage(phone, rulesFor(picked), env);
            return new Response('OK', { status: 200 });
          }
          // Unrecognised reply — clear pending and fall through to normal routing
          await updateUser(phone, { pending_action: null }, env);
          user.pending_action = null;
        }

        if (fastPending && fastPending.need === 'fast_pick') {
          // Row ids are fast names now (2026-07-27); resolveFastReply also
          // still accepts a bare digit, which is what a tap on a menu sent
          // before that change delivers. fast_pick lives 30 minutes, so that
          // window closes on its own.
          const picked = resolveFastReply(reply);
          if (picked) {
            const rules = rulesFor(picked);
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
                ? `Here are the ${ft} rules. To check a specific food, just ask — e.g. *"can I have dal during ${ft}?"*\n\n`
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
            // B52 (2026-09-17): a pasted LABEL is never a city name, and
            // answering it with "Please type the city name" took the core of
            // the product away. Live: ask "when is sunset", never answer, and
            // every pasted ingredients list was refused this way — for up to
            // SEVEN DAYS, the city pending's TTL. Photos still scanned and
            // profile edits still landed, so only the pasted path was dead,
            // which is the path the app itself invites ("or paste it here,
            // like: Ingredients: sugar, salt, wheat flour") in the very
            // message a blocked user keeps seeing.
            //
            // This does NOT preserve the city question, and that is worth
            // being plain about: `pending_action` is one column, so if the
            // scan arms a follow-up of its own ("Also spotted wheat and
            // peanut — flag any?") it replaces the city pending and the
            // sunset question is gone. Verified live. That is the same
            // "user moved on" behaviour every other pending already gets
            // from the branch just below, and it beats the alternative by a
            // wide margin — a lost question the user can retype in three
            // words, against a week with no typed scanning at all.
            if (!looksLikeIngredientList(text)) {
              const max = stalePending.choices?.length || 0;
              const msg = max > 0
                ? `Please reply with a number (1–${max}) or type the city name`
                : `Please type the city name`;
              await sendMessage(phone, msg, env);
              return new Response('OK', { status: 200 });
            }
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
          await sendMessage(phone, `What can I help you with?`, env);
          return new Response('OK', { status: 200 });
        }

        // -- Orphaned bare number ---------------------------------------------
        // User typed "1", "2", etc. but no pending matched (e.g. picker expired
        // after a long gap). Sending to Claude gives a confusing generic reply.
        // Exception: skip if food_followup was just cleared — the number is a
        // valid reply to a numbered menu Claude generated last turn.
        if (/^[1-9]$/.test(text.trim()) && messageType === 'text' && !hadFoodFollowup) {
          await sendMessage(phone, `What would you like help with?`, env);
          return new Response('OK', { status: 200 });
        }
      }

      // -- Food / image catch-all --------------------------------------------
      await handleRebuildFood(phone, text, user, rbIntent, env, {
        messageType, imagePromise, t0, ctx, isNewUser,
      });
      return new Response('OK', { status: 200 });

    } catch (err) {
      console.log('Main handler error:', err.message, err.stack);
      if (debugPhone) {
        const msg = env.DEBUG === 'true'
          ? `⚠️ Error: ${err.message}\n${(err.stack || '').slice(0, 500)}`
          : 'Something went wrong on my end — please try again in a moment';
        try { await sendMessage(debugPhone, msg, env); } catch {}
      }
      return new Response('OK', { status: 200 });
    }
  }
};
