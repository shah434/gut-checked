// ============================================
// edit-parser.js — conversational profile-edit parser (P1-35/P1-52,
// docs/PRD.md F3/F5). Haiku-backed, not a regex: phrasing varies too much
// ("remove gelatin", "stop flagging MSG", "I eat potatoes now", "but I eat
// eggs") for pattern matching to cover reliably. This is the minority path
// — most users tap, they don't type — so it exists to make THAT path
// correct, not so any feature depends on it.
//
// Returns a structured action or the null sentinel on any failure (same
// contract as callClaude/route-fallback.js) — the caller must handle null
// by NOT applying any edit and falling through to normal routing.
// ============================================

import { callClaude } from './claude.js';
import { TAGS } from './watchlist.js';

const VALID_ACTIONS = new Set(['flag', 'unflag', 'unclear']);

function buildParserPrompt() {
  const tagIds = Object.keys(TAGS).join(', ');
  return `You parse ONE WhatsApp message as a request to edit a dietary profile, for a Jain/vegetarian food-safety bot. Reply ONLY with compact JSON, no other text:
{"action":"flag"|"unflag"|"unclear","tag":"<one tag id from the list below, or empty>"}

KNOWN TAG IDS (use ONLY these — never invent one, never use a synonym as the tag value):
${tagIds}

RULES:
- "unflag": the user wants an ingredient to STOP being flagged going forward — "remove gelatin", "stop flagging MSG", "I eat potatoes now", "but I eat eggs", "unflag onion", "don't flag garlic".
- "flag": the user wants an ingredient to START being flagged — "flag peanut for me", "also flag soy", "I don't eat mushrooms", "add dairy to my restrictions".
- "unclear": the message isn't a profile-edit request at all, OR it names something with no matching tag id in the list above. Never guess a close-but-wrong tag — "unclear" with an empty tag is always safer than a wrong tag.
- Map the food/ingredient NAME the user used to the closest matching tag id's CONCEPT (e.g. "onion powder" → onion tag id if one exists in the list, "eggs" → the egg tag id). If genuinely nothing in the list matches, use "unclear".
- This is about the dietary/religious/allergy PROFILE only. A question ("is this vegan?", "can I eat gelatin?") is NOT an edit request — that's "unclear".

Reply with JSON only.`;
}

// Returns { action: 'flag'|'unflag', tag } | { action: 'unclear', tag: null } | null (API/parse failure).
export async function parseProfileEdit(text, env) {
  try {
    const raw = await callClaude(
      [{ role: 'user', content: text }],
      buildParserPrompt(),
      env,
      60
    );
    if (raw === null) return null; // API failure — caller must not apply any edit
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!VALID_ACTIONS.has(parsed.action)) return null;
    if (parsed.action === 'unclear') return { action: 'unclear', tag: null };
    if (typeof parsed.tag !== 'string' || !TAGS[parsed.tag]) return null; // hallucinated/unknown tag — refuse, never guess
    return { action: parsed.action, tag: parsed.tag };
  } catch (err) {
    console.log(`[edit-parser] fail err=${err.message}`);
    return null;
  }
}
