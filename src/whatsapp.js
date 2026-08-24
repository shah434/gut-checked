// ============================================
// whatsapp.js — Meta WhatsApp API functions
// ============================================

import { hashPhone } from './utils.js';
import { LOCATION_SHARE_INVITE } from './prompts.js';

const WA_BASE = `https://graph.facebook.com/v22.0`;

// Returns true/false. Every existing caller ignores the return value (fire-
// and-forget, same as before) — the select form (PRD-select-form.md §7.8) is
// the first caller that needs to know whether the confirmation actually
// went out, so its saved screen can show the "I couldn't message you" receipt
// instead of silently claiming success.
export async function sendMessage(to, text, env) {
  if (!text || !text.trim()) {
    console.log(`[whatsapp] refused_empty_send to=${await hashPhone(to)}`);
    return false;
  }
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: text }
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendMessage_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)}`);
  }
  return res.ok;
}

// Send up to 3 tappable reply buttons. buttons: [{ id, title }] — id must be
// the exact token the typed flow accepts (a tap becomes that text upstream);
// title is capped at 20 chars (WhatsApp hard limit). On ANY send failure this
// falls back to the equivalent numbered-text message, so a stored pending is
// never left waiting on a question the user can't see.
export async function sendButtons(to, bodyText, buttons, env, headerImageUrl = null) {
  const capped = buttons.slice(0, 3);
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'button',
          ...(headerImageUrl ? { header: { type: 'image', image: { link: headerImageUrl } } } : {}),
          body: { text: bodyText },
          action: {
            buttons: capped.map(b => ({
              type: 'reply',
              reply: { id: b.id, title: b.title.slice(0, 20) },
            })),
          },
        },
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendButtons_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)} — falling back to text`);
    // Bulleted TITLES, not "{id} — {title}" (2026-07-27). With digit ids that
    // rendered "1 — Peanut allergy" and taught a numbered reply; ids are words
    // now, so it would have read "peanut — Peanut allergy". Numbers are gone
    // from every user-facing option list, and the title is the thing a user
    // would naturally type back.
    const textVersion = `${bodyText}\n\n${capped.map(b => `• ${b.title}`).join('\n')}`;
    await sendMessage(to, textVersion, env);
  }
}

// Send a tappable list (max 10 rows). rows: [{ id, title, description? }] —
// id must be the exact token the typed flow accepts (a tap becomes that text
// upstream). Title caps at 24 chars, description at 72 (API hard limits).
// Falls back to fallbackText (the classic numbered menu) on any send failure,
// so a stored pending is never left waiting on a menu the user can't see.
export async function sendList(to, bodyText, buttonLabel, rows, env, fallbackText = null) {
  const capped = rows.slice(0, 10);
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: bodyText },
          action: {
            button: buttonLabel.slice(0, 20),
            sections: [{
              rows: capped.map(r => ({
                id: r.id,
                title: r.title.slice(0, 24),
                ...(r.description ? { description: r.description.slice(0, 72) } : {}),
              })),
            }],
          },
        },
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendList_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)} — falling back to text`);
    const textVersion = fallbackText
      || `${bodyText}\n\n${capped.map(r => `${r.id} — ${r.title}${r.description ? ', ' + r.description : ''}`).join('\n')}`;
    await sendMessage(to, textVersion, env);
  }
}

// sendFlow (WhatsApp Flow / "Customize Flow") was DELETED 2026-08-13 with
// flows/customize.json and src/flow-customize.js — built, wired, never
// switched on (it needs Meta business verification this account doesn't
// have), superseded by the select form (PRD-select-form.md, sendCtaUrl
// below), now proven live on staging and prod.

// Send a single URL button (the select form's CTA — PRD-select-form.md
// §10.3; e.g. "Flag and customize" after a scan, "Edit my settings" from
// "my profile"). `url` carries the one-time token (§9); WhatsApp
// caps display_text at 20 chars, same limit as a reply button's title.
// Same fallback discipline as sendFlow/sendButtons/sendList: on any send
// failure, call the caller-supplied `fallback()` — here that's always the
// truncated list picker (§10.1: "the user must never be left with a question
// they cannot answer"), never a generic text rendering of a URL button.
export async function sendCtaUrl(to, bodyText, displayText, url, env, fallback) {
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          body: { text: bodyText },
          action: {
            name: 'cta_url',
            parameters: { display_text: displayText.slice(0, 20), url },
          },
        },
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendCtaUrl_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)} — falling back`);
    if (fallback) await fallback();
  }
}

// Send an approved WhatsApp message TEMPLATE — the only way to combine a URL
// button with quick-reply buttons in one message (a free-form `interactive`
// message allows one or the other, never both — confirmed against Meta's own
// docs while designing the button-priority rework, 2026-08-15).
//
// `bodyParams` — plain strings, one per {{n}} in the template's approved body,
// IN ORDER. Meta rejects a param that is empty/whitespace-only or contains a
// newline, so the caller must never pass a raw multi-line verdict field here
// — flatten/truncate before calling.
//
// `urlButtonParam` — the single value that fills the {{1}} in the template's
// URL button (the select-form token, unprefixed — the template itself already
// has the base URL up to `?token=`). Omit (null) for a template with no URL
// button. Quick-reply buttons with no variables need no entry here at all.
//
// Returns true/false like sendMessage — the caller decides what "the template
// send failed" means for their flow (typically: fall back to the plain
// interactive message this template exists to replace).
// quickReplyOverrides: [{ index, payload }] — one entry per quick-reply
// button whose payload must carry per-message data (e.g. the scan-specific
// `why:<scanId>` on an "Explain more" button). Without this, every
// quick-reply button in a template goes out with whatever static payload
// was set when the template was approved — fine for a button like "Find a
// swap" whose tap resolves through server-side pending state rather than
// the payload itself, but silently wrong for anything the payload itself is
// supposed to carry. Bug found live 2026-08-20: "Explain more" always
// resolved to nothing, because nothing here ever built a `quick_reply`
// component at all.
export async function sendTemplate(to, name, languageCode, bodyParams, urlButtonParam, env, quickReplyOverrides) {
  const components = [];
  if (bodyParams?.length) {
    components.push({
      type: 'body',
      parameters: bodyParams.map((text) => ({ type: 'text', text: String(text) })),
    });
  }
  if (urlButtonParam != null) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: String(urlButtonParam) }],
    });
  }
  for (const { index, payload } of quickReplyOverrides || []) {
    components.push({
      type: 'button',
      sub_type: 'quick_reply',
      index: String(index),
      parameters: [{ type: 'payload', payload: String(payload) }],
    });
  }
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name,
          language: { code: languageCode },
          components,
        },
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendTemplate_error name=${name} status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 300)}`);
    return false;
  }
  return true;
}

// Native "share location" request — renders a Send Location button that opens
// WhatsApp's location UI directly. The share arrives as a normal 'location'
// message (already fully handled by the pin path). On failure, falls back to
// plain text with the manual share instructions, so the ask never dies.
export async function sendLocationRequest(to, bodyText, env) {
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'location_request_message',
          body: { text: bodyText },
          action: { name: 'send_location' },
        },
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendLocationRequest_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)} — falling back to text`);
    await sendMessage(to, bodyText + LOCATION_SHARE_INVITE, env);
  }
}

// emoji defaults to the standard acknowledgment; image scans pass 🔍 (P1-27)
// so the reaction itself signals "reviewing" — alongside the native typing
// indicator (sendTypingIndicator) already sent for images — while the longer
// Claude call runs. No second reaction after processing; one acknowledgment
// is enough.
// Default reaction on a TEXT message — the "I've got this, I'm working on it"
// signal while the Claude call runs. 👀 replaced 🙏🏾 on 2026-08-24 (W12): the
// emoji removal is everywhere, and this one is user-visible (it lands on their
// message bubble), but it could not simply be deleted — an empty reaction
// removes the acknowledgement rather than neutralising it.
//
// 👀 rather than a checkmark on purpose: this fires BEFORE the answer exists,
// so anything that reads as "done" would be a lie for the ~11s the scan takes.
// It also matches the two acks already in use — 🔍 for an image (worker.js's
// call site) and SCAN_ACK's "reading the label… 👀".
export async function sendReaction(to, messageId, env, emoji = '👀') {
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'reaction',
        reaction: {
          message_id: messageId,
          emoji
        }
      })
    }
  );
  if (!res.ok) {
    console.log(`[whatsapp] sendReaction_error status=${res.status} to=${await hashPhone(to)}`);
  }
}

// Native WhatsApp typing indicator ("...") — shows for up to 25s or until the
// next message to `to` is sent, whichever is first. Marks the inbound message
// as read at the same time (required by the API for the indicator to show).
// Fire-and-forget, same posture as sendReaction — never blocks the reply.
export async function sendTypingIndicator(to, messageId, env) {
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
        typing_indicator: { type: 'text' },
      })
    }
  );
  if (!res.ok) {
    console.log(`[whatsapp] sendTypingIndicator_error status=${res.status} to=${await hashPhone(to)}`);
  }
}

export async function sendImage(to, imageUrl, caption, env) {
  const res = await fetch(
    `${WA_BASE}/${env.PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'image',
        image: {
          link: imageUrl,
          caption
        }
      })
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[whatsapp] sendImage_error status=${res.status} to=${await hashPhone(to)} body=${errBody.slice(0, 200)}`);
  }
}

export async function getImageAsBase64(imageId, mimeType, env) {
  const mediaRes = await fetch(
    `${WA_BASE}/${imageId}`,
    { headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}` } }
  );
  if (!mediaRes.ok) {
    throw new Error(`WhatsApp media metadata fetch failed: ${mediaRes.status}`);
  }
  const mediaData = await mediaRes.json();

  const imgRes = await fetch(mediaData.url, {
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}` }
  });

  const imgBuffer = await imgRes.arrayBuffer();
  const bytes = new Uint8Array(imgBuffer);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return {
    base64: btoa(binary),
    mimeType: mimeType || 'image/jpeg'
  };
}
