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
import { renderSelectPage, renderStatusPage } from './select-form.js';
import { sanitizePayload, computePlan, buildConfirmDialog, buildConfirmationMessage, applySubmit } from './select-apply.js';
import { getUser } from './database.js';
import { sendMessage } from './whatsapp.js';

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

  const storedIds = (row.prefill?.screen1?.rows || []).map((r) => r.id);
  const sanitized = sanitizePayload(user, storedIds, payload);
  const plan = computePlan(user, sanitized);

  // §7.5/§7.6/§7.6.1 — one combined confirm, checked BEFORE any lease is
  // taken and before anything is written. A 409 here costs nothing to retry:
  // the client resubmits the exact same payload with confirmed:true.
  if (plan.confirmNeeded && !confirmed) {
    return jsonResponse({ confirm: buildConfirmDialog(user, plan) }, 409);
  }

  const result = await applySubmit(token, phone, user, plan.fields, env);
  if (!result.ok) {
    return jsonResponse({ ok: false }, 500);
  }

  // §7.8 — the SERVER sends the WhatsApp confirmation, the moment the save
  // is committed, never gated on the user tapping anything else. sendMessage
  // (whatsapp.js) already swallows its own failures and only logs — there is
  // no signal here to distinguish "sent" from "silently failed", so this is
  // best-effort like every other send in the app, awaited so a fast Worker
  // shutdown can't drop it.
  const confirmation = buildConfirmationMessage(plan);
  const waText = [confirmation.headline, ...confirmation.lines].join('\n\n');
  await sendMessage(phone, waText, env);

  return jsonResponse({
    ok: true,
    headline: confirmation.headline,
    confirmationLines: confirmation.lines,
    // Deliberately NOT env.BOT_WA_LINK (found live, 2026-08-13): that var is
    // pinned to the PROD number on purpose, for a DIFFERENT job — leading a
    // FORWARDED verdict back to the real bot even when the forwarder is on
    // staging. Reused here it sent a staging tester back to prod's chat,
    // which is a different number than the one that just replied. A bare
    // wa.me with no number just opens WhatsApp itself, landing on whichever
    // chat (staging or prod) the person actually came from — always right,
    // never a guess.
    waLink: 'https://wa.me',
  });
}
