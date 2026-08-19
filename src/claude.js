// ============================================
// claude.js — Anthropic Claude API function
// Uses prompt caching for cost reduction
// ============================================

import { stripLoneSurrogates } from './utils.js';

// Single source of truth for the model and its pricing. If MODEL_ID changes,
// update PRICES to match the new model's rates.
export const MODEL_ID = 'claude-haiku-4-5-20251001';

// $ per million tokens. cacheWrite matches the 1h cache TTL set in utils.js
// buildSystemPrompt (2x write premium, vs 1.25x for the old 5-min default).
// Keep these in sync — if the TTL in utils.js ever changes, update this too.
export const PRICES = {
  input: 1,
  cacheWrite: 2,
  cacheRead: 0.10,
  output: 5,
};

// The apology callers send when callClaude returns null. Kept here so every
// journey uses identical wording and it can never be mistaken for a verdict.
export const CLAUDE_UNAVAILABLE =
  'Sorry — I could not process that right now. Please try again in a moment 🙏🏾';

// maxTokens defaults to 250 (tight, for 3-line verdicts). Journeys that
// genuinely need a longer answer — e.g. restaurant lists — pass a higher
// value explicitly. This keeps brevity the default everywhere else.
//
// Returns the model's text, or NULL on any failure (HTTP error, empty
// content, network error). Callers MUST handle null: send CLAUDE_UNAVAILABLE
// themselves and skip history/pending writes — an apology string must never
// flow through verdict correction or be saved as if Claude said it.
// Shared by callClaude and callClaudeStructured. Strips lone UTF-16 surrogates
// from every string we send — a truncated emoji anywhere (history, search
// snippets, a caption) leaves a lone surrogate the API rejects with 400
// "no low surrogate in string".
function sanitize(messages, system) {
  const safeMessages = messages.map(m => {
    if (typeof m.content === 'string') return { ...m, content: stripLoneSurrogates(m.content) };
    if (Array.isArray(m.content)) return {
      ...m,
      content: m.content.map(b =>
        (b && b.type === 'text' && typeof b.text === 'string') ? { ...b, text: stripLoneSurrogates(b.text) } : b),
    };
    return m;
  });
  const safeSystem = Array.isArray(system)
    ? system.map(b => (b && typeof b.text === 'string') ? { ...b, text: stripLoneSurrogates(b.text) } : b)
    : (typeof system === 'string' ? stripLoneSurrogates(system) : system);
  return { safeMessages, safeSystem };
}

// Accumulates approx daily cost off the critical path. Shared by both callers.
function trackSpend(data, env, ctx, label = '') {
  const spendUpdate = (async () => {
    try {
      const u = data.usage;
      if (u && env.KV) {
        const cost = (u.input_tokens || 0) / 1e6 * PRICES.input
                   + (u.cache_creation_input_tokens || 0) / 1e6 * PRICES.cacheWrite
                   + (u.cache_read_input_tokens || 0) / 1e6 * PRICES.cacheRead
                   + (u.output_tokens || 0) / 1e6 * PRICES.output;
        console.log(`[cost]${label} in=${u.input_tokens} cache_w=${u.cache_creation_input_tokens||0} cache_r=${u.cache_read_input_tokens||0} out=${u.output_tokens}`);
        const key = `spend:${new Date().toISOString().slice(0, 10)}`;
        const cur = parseFloat(await env.KV.get(key) || '0');
        await env.KV.put(key, String(cur + cost), { expirationTtl: 172800 });
      }
    } catch {}
  })();
  if (ctx) ctx.waitUntil(spendUpdate);
}

export async function callClaude(messages, system, env, maxTokens = 250, ctx = null) {
  try {
    const { safeMessages, safeSystem } = sanitize(messages, system);

    const res = await fetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: MODEL_ID,
          max_tokens: maxTokens,
          system: safeSystem,
          messages: safeMessages
        })
      }
    );

    const data = await res.json();

    if (res.status !== 200) {
      console.log('Claude API error:', res.status, JSON.stringify(data.error));
      return null;
    }

    if (!data.content || !data.content[0]) {
      console.log('Claude returned no content');
      return null;
    }

    // Deferred via ctx.waitUntil when available, otherwise fire-and-forget
    // (Worker stays alive for the main response).
    trackSpend(data, env, ctx);

    return data.content[0].text;

  } catch (err) {
    console.log('callClaude error:', err.message);
    return null;
  }
}

// ── Structured output ───────────────────────────────────────────────────────
// Forces a single tool call and returns the parsed `input` object.
//
// Why this exists: the image path previously asked for a strict text format
// ("your ENTIRE reply must be PRODUCT: ...") and then branched on
// `startsWith('PRODUCT:')`. Compliance was probabilistic — observed failing on
// 2 of 2 traced scans — and each failure cost an extra vision call to re-ask
// (name_extract_retry) or left a capability unreachable entirely (the barcode
// block was nested inside the PRODUCT: branch, so a name-extraction failure
// meant a legible barcode in the frame was never even looked at).
//
// A forced tool call makes the response shape a constraint rather than a
// request, so branch selection stops being prose parsing.
//
// Same null-on-failure contract as callClaude: returns NULL on any HTTP error,
// missing tool_use block, or network failure. Every caller must handle null.
// `temperature` defaults to 0 (2026-08-19) — every current caller
// (identify.js's SCAN_TOOL vision extraction, extractIngredientsFromLookup)
// is objective transcription ("read exactly what's printed"), never
// creative generation, and this call never set a temperature at all before
// now — the API default (1.0, full sampling randomness) is exactly wrong
// for that job. Live bug: the SAME photo, resent, produced a different
// ingredient list on each vision call — a preservative transcribed as
// "Potassium Sorbate" once and "Natamycin" the next time, two visually
// dissimilar words, not a plausible OCR ambiguity. See MEMORY.md's
// vision-extraction-consistency-todo for the fuller investigation — 0
// reduces sampling variance, it does not guarantee bit-for-bit determinism
// (a general limitation of parallelized inference), so this is a measured
// improvement, not a claimed full fix.
export async function callClaudeStructured(messages, system, env, tool, maxTokens = 1200, ctx = null, temperature = 0) {
  try {
    const { safeMessages, safeSystem } = sanitize(messages, system);

    const res = await fetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: MODEL_ID,
          max_tokens: maxTokens,
          temperature,
          system: safeSystem,
          messages: safeMessages,
          tools: [tool],
          tool_choice: { type: 'tool', name: tool.name },
        })
      }
    );

    const data = await res.json();

    if (res.status !== 200) {
      console.log('Claude API error (structured):', res.status, JSON.stringify(data.error));
      return null;
    }

    trackSpend(data, env, ctx, ' structured');

    // tool_choice forces exactly one tool_use block, but never assume it —
    // a malformed response must return null, not throw.
    const block = (data.content || []).find((b) => b && b.type === 'tool_use');
    if (!block || !block.input || typeof block.input !== 'object') {
      console.log('Claude returned no tool_use block');
      return null;
    }
    return block.input;

  } catch (err) {
    console.log('callClaudeStructured error:', err.message);
    return null;
  }
}
