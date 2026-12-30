// ============================================
// select-route.js — HTTP wiring for GET /select and POST /api/select
// (PRD-select-form.md §9, §9.2, §9.3, §9.6).
//
// worker.js does dispatch only (its own header comment) — this is the
// business logic for the ONE other HTTP surface the worker has ever had
// besides the WhatsApp webhook (§1: "the main risk, and §9 is about
// containing it").
// ============================================

import { lookupSession, sessionIsLive } from './select-session.js';
import { hashPhone } from './utils.js';
import { renderSelectPage, renderStatusPage } from './select-form.js';
import { sanitizePayload, computePlan, buildConfirmDialog, buildConfirmationMessage, applySubmit } from './select-apply.js';
import { getUser, fetchProfile, PROFILE_SELECT_FIELDS } from './database.js';
import { sendMessage } from './whatsapp.js';
import { sendFollowUpAfterRuleEdit } from './pending-registry.js';

// §9.2 — every response from this surface carries these. CSP is deliberately
// this tight: the page is inline-everything by construction, and it posts
// via fetch rather than a <form>, so form-action can be 'none'.
const SECURITY_HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'",
};

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

const USED_OR_EXPIRED = 'This link has already been used. Send us a message and we’ll open a fresh one.';

// §9.3 — every junk request still costs a DB lookup, so this caps requests
// per CF-Connecting-IP per minute. Deliberately loose (30/min): carrier NAT
// puts many real users behind one address, and this is the audience the form
// exists for. Same KV counter shape as the existing `ratelimit:${phone}` key,
// namespaced separately since there's no phone number until AFTER the token
// lookup — the thing this is protecting.
const RATE_LIMIT_PER_MIN = 30;
async function isRateLimited(req, env, bucket) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const minute = Math.floor(Date.now() / 60000);
  const key = `select_rl:${bucket}:${ip}:${minute}`;
  let count = 0;
  try {
    count = parseInt((await env.KV.get(key)) || '0', 10);
  } catch (err) {
    console.log(`[select-route] ratelimit_read_error err=${err.message}`);
    return false; // fail open — a KV outage must not take the form down
  }
  if (count >= RATE_LIMIT_PER_MIN) return true;
  // Best-effort increment, same posture as the webhook's own per-user
  // counter (worker.js) — losing one increment under a soft cap changes
  // nothing worth awaiting for.
  try { await env.KV.put(key, String(count + 1), { expirationTtl: 120 }); } catch { /* non-fatal */ }
  return false;
}

// GET /select?token=... — build and serve the page. ALWAYS looks the token
// up (§9.6), whatever it looks like, so a malformed token can't answer
// measurably faster than a real-but-expired one.
export async function handleSelectPage(req, url, env) {
  if (await isRateLimited(req, env, 'page')) return new Response(null, { status: 429 });

  const token = url.searchParams.get('token');
  const row = await lookupSession(token, env);
  if (!sessionIsLive(row)) return htmlResponse(renderStatusPage(USED_OR_EXPIRED));

  // The stored prefill IS the page's model (§9.4) — no second DB read here.
  return htmlResponse(renderSelectPage(row.prefill, token));
}

// POST /api/select — { token, payload, confirmed }.
export async function handleSelectApi(req, env, ctx) {
  if (await isRateLimited(req, env, 'api')) return new Response(null, { status: 429 });

  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false }, 400);
  }
  const { token, payload, confirmed } = body || {};

  const row = await lookupSession(token, env);
  if (!sessionIsLive(row)) return jsonResponse({ ok: false, reason: 'expired' }, 410);

  const phone = row.phone_number;
  const user = await getUser(phone, env);
  if (!user) {
    console.log('[select-route] submit_no_user');
    return jsonResponse({ ok: false }, 500);
  }
  // Profile fields fresh from Supabase, the same reconciliation worker.js
  // runs on every message (one shared list, database.js). getUser alone is
  // the KV copy — up to 60s stale, and missing any column added since it was
  // cached — which here would mean planning removals against a stale rule
  // set, and (2026-09-24) never seeing rule_advisory_warn at all: no "may
  // contain" question, and a removed allergy keeping its warn-only answer.
  // Best-effort: on a fetch error the KV copy is what we had before.
  const freshProfile = await fetchProfile(phone, env);
  if (freshProfile && freshProfile.exists) {
    for (const f of PROFILE_SELECT_FIELDS) {
      if (freshProfile[f] !== undefined) user[f] = freshProfile[f];
    }
  }

  // Only the rows screen 1 ACTUALLY RENDERED, and only when that screen was
  // visible at all. Both halves matter now that an unchecked row is recorded
  // as a real answer (select-apply.js's computePlan):
  //
  //   - `visible: false` is the scan-mode link whose scan turned up nothing
  //     allergy-tier, and the `hideDiet` allergy link's mirror case. The
  //     form opens straight on screen 2 and the user never sees an allergy
  //     box, so an empty screen1Checked means "never asked", not "no".
  //     Passing [] here is what keeps those submissions from silencing every
  //     allergy ask the user has never been shown.
  //   - A session row written before this change has no `visible` key, so it
  //     reads falsy and records nothing — the old behaviour, which is the
  //     safe direction to fail in.
  //
  // Narrowing the allowlist to the same set is correct too: when screen 1
  // didn't render, it has nothing to submit, and allowedScreen1Ids(user)
  // still covers the eight + held either way (select-apply.js §9).
  const storedIds = row.prefill?.screen1?.visible
    ? (row.prefill?.screen1?.rows || []).map((r) => r.id)
    : [];
  // A payload carrying none of the three keys the form actually sends is a
  // malformed submission, not an empty one — reject it BEFORE anything is
  // committed, and leave the session usable.
  //
  // Found 2026-09-14: posting {"screen2":"Jain"} (wrong key) answered
  // {"ok":true,"headline":"✅ Saved."} and consumed the one-shot session, so
  // the next correctly-shaped submission got 410 expired. The user is told it
  // saved, nothing they chose is applied, and their link is dead.
  //
  // This is deliberately narrower than "the plan changed nothing". An empty
  // plan can be a REAL answer — an allergy screen submitted with every box
  // untouched records exactly that (commit a1a7ab3), and must still commit.
  // The difference is whether the client sent a shape this endpoint knows.
  // A real browser always sends at least one of these keys.
  const payloadShapeKnown = payload && typeof payload === 'object'
    && ('diet' in payload || 'screen1Checked' in payload || 'variance' in payload);
  if (!payloadShapeKnown) {
    console.log(`[select-route] submit_bad_payload phone=${await hashPhone(phone)} keys=${JSON.stringify(Object.keys(payload || {})).slice(0, 120)}`);
    return jsonResponse({ ok: false, reason: 'bad_payload' }, 400);
  }

  const sanitized = sanitizePayload(user, storedIds, payload);
  const plan = computePlan(user, sanitized);

  // §7.5/§7.6/§7.6.1 — one combined confirm, checked BEFORE any lease is
  // taken and before anything is written. A 409 here costs nothing to retry:
  // the client resubmits the exact same payload with confirmed:true.
  if (plan.confirmNeeded && !confirmed) {
    return jsonResponse({ confirm: buildConfirmDialog(user, plan) }, 409);
  }

  // Nothing to apply — say so, and DON'T burn the session.
  //
  // A submission the server could not act on used to return
  // {"ok":true,"headline":"✅ Saved."} and commit the one-shot session anyway,
  // so the next (correct) submission got 410 expired: the user was told it
  // saved, nothing changed, and their link was dead (2026-09-14). A real
  // browser sends a shape the server understands, so this needs version skew
  // or a client bug to happen — but it is exactly the failure that must not
  // be silent, because the user has no other way to find out.
  //
  // The test is deliberately BROADER than plan.fields being empty:
  // `fields` can legitimately carry nothing but an ask_state ledger touch,
  // which IS a real answer ("an untouched allergy box is an answer", commit
  // a1a7ab3) and must still commit. So this only fires when the payload
  // produced no rule change, no diet change, no variance change AND no
  // ledger write at all.
  const appliesNothing =
    !plan.added.length && !plan.removed.length && !plan.dietChanged
    && !plan.variance.allowed.length && !plan.variance.avoided.length
    && Object.keys(plan.fields).length === 0;
  if (appliesNothing) {
    console.log(`[select-route] submit_no_op phone=${await hashPhone(phone)}`);
    return jsonResponse({
      ok: true,
      headline: 'Nothing to change.',
      confirmationLines: ["I didn't get any changes from that — your settings are as they were.", 'Your link still works, so you can try again.'],
      ...(env.SELECT_FORM_WA_NUMBER ? { waLink: `https://wa.me/${env.SELECT_FORM_WA_NUMBER}` } : {}),
    });
  }

  const result = await applySubmit(token, phone, user, plan.fields, env);
  if (!result.ok) {
    return jsonResponse({ ok: false }, 500);
  }

  // §7.8 — the SERVER sends the WhatsApp confirmation, the moment the save
  // is committed, never gated on the user tapping anything else. The profile
  // change stands either way (it is saved; unwinding it would be worse) —
  // sendMessage's own true/false return only decides which receipt the
  // SAVED SCREEN shows, never whether the write itself succeeded.
  const confirmation = buildConfirmationMessage(plan);
  const waText = [confirmation.headline, ...confirmation.lines].join('\n\n');
  const messageSent = await sendMessage(phone, waText, env);

  // The "may contain" question for any allergy this form just added
  // (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md). Its own message, AFTER the
  // receipt above — whose delivery decides the saved screen's wording and
  // must stay a plain send. No confirmation text here (the receipt was it),
  // and no diet question: the form carries the diet itself. Best-effort — a
  // failure leaves every allergy strict, which is the default anyway.
  if (messageSent && plan.added?.length) {
    try {
      await sendFollowUpAfterRuleEdit({
        phone, user: { ...user, ...plan.fields }, env, waitCtx: ctx,
        addedRuleIds: plan.added, source: 'select_form', allowDietChain: false,
      });
    } catch (err) {
      console.log(`[select-route] advisory_ask_error err=${err.message}`);
    }
  }

  return jsonResponse({
    ok: true,
    // §7.8's exact fallback receipt when the save landed but the WhatsApp
    // message didn't — the page becomes the confirmation instead of relying
    // on a message that never arrived.
    headline: messageSent ? confirmation.headline : '✅ Saved.',
    confirmationLines: messageSent
      ? confirmation.lines
      : ["I couldn't message you just now — your settings are updated.", 'Send Gut Checked any message to pick up where you left off.'],
    // wa.me/<number> — the CORRECT documented format (a bare wa.me with no
    // number is what broke this, §7.8). env.SELECT_FORM_WA_NUMBER is THIS
    // environment's own bot number, same per-environment reasoning as
    // SELECT_FORM_ORIGIN — never env.BOT_WA_LINK, which is deliberately
    // pinned to prod for a different job. Omitted (no button) if the var
    // isn't set, rather than guessing.
    ...(env.SELECT_FORM_WA_NUMBER ? { waLink: `https://wa.me/${env.SELECT_FORM_WA_NUMBER}` } : {}),
  });
}
