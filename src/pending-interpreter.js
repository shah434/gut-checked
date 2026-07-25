// ============================================
// pending-interpreter.js — context-aware fallback for pending-ask replies
// (2026-07-24). The reusable primitive behind "stop building out regex":
// when a user is mid-flow (an ask with a fixed set of options is pending)
// and their reply did NOT exact-match any option, don't silently drop it —
// ask Haiku, IN THE CONTEXT of the exact question that was posed, whether
// the reply picks one of the options, changed the subject, or is unclear.
//
// This is the SAME architecture already established this session (dictionary/
// deterministic first, LLM only for the residue, ask-don't-guess when
// unsure), applied at the dispatch layer instead of inside a parser:
//   - The caller does the cheap exact-token match itself FIRST. A tap, a
//     bare digit, the literal option token — none of those ever reach here,
//     so the common case stays free and instant.
//   - Only a genuinely free-form reply to an active ask spends one Haiku
//     call. Rare by construction (you have to be mid-ask AND off-script).
//   - When even Haiku is unsure, the caller RE-ASKS the original question
//     rather than guessing an option or dropping the turn.
//
// GENERIC on purpose: it takes a question string + labeled options + the
// reply, and returns which option (if any). It knows nothing about diets,
// allergies, or variance points — each caller reconstructs its own question/
// options (reusing its own ask-builder as the single source of truth) and
// maps the returned option id back to its own resolution. That's what lets
// one primitive serve every profile-ask resolver instead of each growing
// its own bespoke fuzzy-reply handling.
// ============================================

import { callClaude } from './claude.js';

// Returns one of:
//   { decision: 'answer', id }   — the reply chose the option with this id
//                                  (guaranteed to be one of the given ids)
//   { decision: 'unrelated' }    — not an answer to this question at all;
//                                  the caller should fall through to normal
//                                  routing (its existing "return false")
//   { decision: 'unclear' }      — looks like an attempted answer but is
//                                  genuinely ambiguous; the caller should
//                                  RE-ASK the original question
//   null                         — API/parse failure. Same contract as
//                                  callClaude/route-fallback: the caller
//                                  falls through unchanged (never blocks or
//                                  guesses on an interpreter failure).
//
// A model reply that claims 'answer' but names an id NOT in the option set
// is downgraded to 'unclear' — acting on an option that wasn't offered is
// never safe; re-asking always is.
export async function interpretPendingReply({ question, options, reply }, env) {
  const ids = (options || []).map((o) => o.id);
  if (!ids.length) return null;
  try {
    const raw = await callClaude(
      [{ role: 'user', content: reply }],
      buildInterpreterPrompt(question, options),
      env,
      60
    );
    if (raw === null) return null; // API failure — caller falls through
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    const decision = parsed?.decision;
    if (decision === 'unrelated') return { decision: 'unrelated' };
    if (decision === 'answer') {
      const id = typeof parsed.id === 'string' ? parsed.id : null;
      // An id the model invented (not among the offered options) must never
      // be acted on — safer to re-ask than to resolve a choice never shown.
      return ids.includes(id) ? { decision: 'answer', id } : { decision: 'unclear' };
    }
    // Anything else (including an explicit 'unclear', or a junk value) →
    // re-ask. Never a silent drop.
    return { decision: 'unclear' };
  } catch (err) {
    console.log(`[pending-interpreter] fail err=${err.message}`);
    return null;
  }
}

function buildInterpreterPrompt(question, options) {
  const optionLines = options.map((o) => `  "${o.id}" = ${o.label}`).join('\n');
  return `A user of a food-safety WhatsApp bot was asked this question, with a fixed set of tappable options:

QUESTION: ${question}

OPTIONS (id = what it means):
${optionLines}

They replied in free text instead of tapping. Decide what their reply means. Reply ONLY with compact JSON, no other text:
{"decision":"answer"|"unrelated"|"unclear","id":"<the option id they chose, or empty>"}

RULES:
- "answer": the reply clearly chooses ONE of the options above. Set "id" to that option's id. Match by MEANING, not wording — "yeah that's fine", "sure it's ok", "we eat that" all choose whichever option means "it's fine". "no", "keep avoiding it", "we don't eat that" choose the "avoid"/"keep flagging" option.
- "unrelated": the reply is NOT trying to answer this question at all — it's a new question or a change of subject (e.g. "what time is sunset?", "is maggi vegetarian?"). Set "id" to empty.
- "unclear": it looks like they're trying to answer, but you genuinely can't tell WHICH option. Set "id" to empty. When in doubt between "answer" and "unclear", choose "unclear" — guessing the wrong option is worse than asking again.
- Never invent an id that isn't in the list above.

Reply with JSON only.`;
}
