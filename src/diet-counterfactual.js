// ============================================
// diet-counterfactual.js — "what would this scan have said under a diet you
// haven't told me about?"
//
// THE POINT, and the thing it must never become. A user with no diet gets
// honest but generic answers, and has no way to see what they're missing —
// "Customize further" is an abstract offer with no evidence behind it. This
// answers the concrete version: on THIS label, is there anything a diet would
// have caught that we didn't?
//
// It is used to decide WHETHER to speak. It is never used to decide WHO the
// user is. That distinction is the whole design:
//
//   ✗ "If you'd told me you were Jain, this would have been a ❌"
//   ✓ "This has onion. Some diets avoid it."
//
// The first names an identity at someone based on a snack label, and raises a
// ❌ about food that is fine for them. tradition-ask.js states the rule this
// follows: a label is a VOLUME CONTROL, not evidence — it decides how often
// we speak, never how confident we are about a person. A samosa mix looks
// identical to a Jain, a Swaminarayan, and someone with no rules at all.
//
// PURE. No I/O, no env, no clock. Runs the same evaluator the real verdict
// uses, against profiles nobody has claimed, and throws the verdicts away
// keeping only the ingredient names.
//
// COST. The five hypothetical profiles are resolved ONCE at module load, not
// per request — they are constants. What runs per scan is five calls to an
// already-pure evaluator over an already-tagged list.
//
// SAFETY. Strictly read-only and strictly additive: nothing here can change a
// verdict, a restriction, or a stored profile. The worst a bug in this file
// can do is show or withhold one line of prose.
// ============================================

import { effectiveRestrictions } from './profiles.js';
import { evaluateVerdict } from './verdict-eval.js';

// The diets the picker actually offers (onboarding.js's DIET_PICKLIST rows,
// minus "Skip for now"). Deliberately the OFFERED set, not every diet the
// parser can resolve: pointing at something a user cannot then tap would be
// a dead end, and halal/non-vegetarian are not offered on purpose.
//
// Written as the user shapes the diet writers produce (pending-registry.js's
// resolveDietPick), so these resolve through exactly the same code a real
// pick would — including confirmed_profiles, without which effectiveRestrictions
// would treat every one of them as disclosure mode and return nothing.
const CANDIDATE_USERS = [
  { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] },
  { base_diet: 'eggetarian', confirmed_profiles: ['eggetarian'] },
  { base_diet: 'vegan', confirmed_profiles: ['vegan'] },
  { base_diet: 'vegetarian', religious_overlay: 'jain' },
  { base_diet: 'vegetarian', religious_overlay: 'swaminarayan' },
];

const CANDIDATE_PROFILES = CANDIDATE_USERS.map((u) => effectiveRestrictions(u));

// Every ingredient a profile would flag on this label. Names only — the
// verdicts themselves are deliberately discarded, so nothing downstream can
// accidentally present a hypothetical as a real result.
function violationNames(taggedIngredients, profile) {
  const evald = evaluateVerdict(taggedIngredients, profile);
  if (evald?.mode === 'disclosure') {
    return evald.vegCall?.verdict === 'not_safe' && evald.vegCall.deciding
      ? [evald.vegCall.deciding.name]
      : [];
  }
  if (evald?.verdict !== 'not_safe') return [];
  const list = (evald.violations?.length ? evald.violations : (evald.deciding ? [evald.deciding] : []));
  return list.map((v) => v?.name).filter(Boolean);
}

// What would a diet have caught here that this user's CURRENT rules do not?
//
//   taggedIngredients  the scan's tagged list
//   profile            the user's real effectiveRestrictions output
//
// Returns { missed: [names] } — ingredients at least one offered diet would
// flag and the user's own rules would not, in first-seen order.
//
// The subtraction is what makes this honest. A user carrying base_diet's
// assumed vegetarian rules already gets gelatin flagged, so gelatin is not
// something they are "missing" and saying so would be a manufactured alarm.
// Only the genuine gap is returned.
//
// An empty result is the COMMON case and the correct one: on a plain
// vegetarian biscuit every offered diet agrees, so there is nothing a diet
// would have told this user, and the right thing to say is nothing.
export function dietGap(taggedIngredients, profile) {
  if (!Array.isArray(taggedIngredients) || !taggedIngredients.length) return { missed: [] };

  const already = new Set(violationNames(taggedIngredients, profile));
  const missed = [];
  const seen = new Set();
  for (const candidate of CANDIDATE_PROFILES) {
    for (const name of violationNames(taggedIngredients, candidate)) {
      if (already.has(name) || seen.has(name)) continue;
      seen.add(name);
      missed.push(name);
    }
  }
  return { missed };
}

// The one line this produces, or null.
//
// Names the INGREDIENT and attributes the rule to "some diets" — never to the
// reader, and never to a named tradition. "Some diets avoid it" is true for
// every reader regardless of who they are, which is the property that makes
// it safe to show to someone we know nothing about.
//
// Caps at two names. A long list reads as a warning about the food, which
// this is not: the food is fine, the point is that our answer is incomplete.
export function dietGapLine(taggedIngredients, profile) {
  const { missed } = dietGap(taggedIngredients, profile);
  if (!missed.length) return null;
  const named = missed.slice(0, 2).join(' and ');
  return `👀 This has ${named.toLowerCase()}. Some diets avoid that — tell me yours and I'll check for it.`;
}
