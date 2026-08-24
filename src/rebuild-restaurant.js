// ============================================
// rebuild-restaurant.js — v3.1 restaurant journey (thin; shared city core)
// ============================================
// Same shape as rebuild-sunset.js. Supplies only what's unique to restaurant:
// the ask-city prompt and how to answer once we have a resolved place.
// ============================================
import { cityJourneyClaims, handleCityJourney } from './rebuild-city-journey.js';
import { searchRestaurants, searchTemples } from './location.js';
import { sendMessage } from './whatsapp.js';
import { updateUser } from './database.js';
import { serializePending } from './pending.js';
import { LOCATION_SHARE_FOR_RESULTS } from './prompts.js';
import { overlayCategoryFor, effectiveRestrictions, ALLERGY_ONLY_CATEGORIES } from './profiles.js';

export function rebuildRestaurantClaims(user, intent, text) {
  return cityJourneyClaims(user, intent, 'restaurant', text);
}

// The cuisine search tag used to hard-default every non-BAPS user to "Jain
// friendly" — so a plain vegetarian or vegan user's "restaurants near me"
// got searched/labeled against the stricter Jain standard, not their own.
// Reflects the user's ACTUAL overlay/diet instead: Jain/BAPS get their
// tradition's tag (still the strictest, most useful search term for them);
// everyone else gets 'vegan friendly' or 'vegetarian friendly', matching
// the product's own default lens (BUSINESS_PLAN — vegetarian is the base).
export function restaurantDietTag(user) {
  const overlay = user.religious_overlay;
  if (overlay === 'swaminarayan') return 'BAPS Swaminarayan friendly';
  if (overlay === 'jain') return 'Jain friendly';
  if (user.base_diet === 'vegan') return 'vegan friendly';
  return 'vegetarian friendly';
}

// W2 (docs/SPEC_UX_REMEDIATION_2026-08-24.md) — the profile the ask layer
// spent five scans building was ignored here entirely: this journey read
// only religious_overlay/base_diet, never effectiveRestrictions.
//
// This does NOT feed allergy words into the Google Places query. A
// restaurant has no ingredient panel, so a search term like "peanut-free"
// would be Google full-text-matching a business description, not filtering
// anything — a list that reads as checked when it was not is worse than one
// that visibly was not (the spec's own explicit non-goal). The honest fix is
// disclosure, not a fake filter: name what could not be checked, once, after
// real results.
//
// Only a DECLARED allergy is named — profiles.js's own `ALLERGY_ONLY_CATEGORIES`
// (peanut/tree_nut/sesame/soy/shellfish/egg/gluten_free), the same list
// `hasConfirmedAllergy` and `select-apply.js` already use to mean "the user
// explicitly confirmed a real allergy," not merely a tag that happens to sit
// at the ALLERGY tier.
//
// Matched on the restriction's OWN `category` field, never `violatingTags` —
// a vegetarian/eggless base-diet restriction legitimately lists 'egg' among
// its violatingTags (it restricts egg-containing products), which would make
// a violatingTags scan wrongly fire "Egg" on every vegetarian user. `category`
// only reads that way when the user actually confirmed the allergy itself:
// `peanut` (a direct category pick) or `tag:peanut` (a free-text flag that
// happens to share the allergy category's id — see profiles.js's addTag).
export function allergyDisclosureNames(user) {
  const profile = effectiveRestrictions(user);
  if (!profile.hasProfile) return [];
  const names = profile.restrictions
    .filter((r) => ALLERGY_ONLY_CATEGORIES.some((cat) => r.category === cat || r.category === `tag:${cat}`))
    .map((r) => r.label.replace(/ allerg(y|ic).*/i, ''));
  return [...new Set(names)];
}

export function allergyDisclosure(user) {
  const names = allergyDisclosureNames(user);
  if (!names.length) return '';
  return `\n\nI can't see their kitchen — worth asking about ${names.join(', ')} when you call.`;
}

function formatPlaces(results) {
  return results.slice(0, 5).map(p => {
    const name = p.displayName?.text || 'Unnamed';
    const addr = p.formattedAddress || '';
    const phoneNo = p.nationalPhoneNumber ? `\n📞 ${p.nationalPhoneNumber}` : '';
    const website = p.websiteUri ? `\n🌐 ${p.websiteUri}` : '';
    const rating = p.rating ? `⭐ ${p.rating}` : '';
    const open = p.regularOpeningHours?.openNow != null
      ? (p.regularOpeningHours.openNow ? ' | Open now' : ' | Closed now')
      : '';
    const ratingLine = (rating || open) ? `\n${rating}${open}` : '';
    return `*${name}*\n${addr}${phoneNo}${website}${ratingLine}`;
  }).join('\n\n');
}

async function answerRestaurant(phone, user, place, intent, env) {
  const isTemple = intent.params?.place_type === 'temple';

  // `place` already reflects the correct priority:
  //   1. WhatsApp location pin  →  reverseGeocoded pin coordinates
  //   2. City typed in message  →  geocoded city coordinates
  //   3. Saved profile city     →  placeFromSaved(user) coordinates
  // Always use place coords for locationBias so Google Places searches
  // the right spot regardless of which path resolved the location.
  const coords = { lat: place.latitude, lng: place.longitude };
  const loc = [place.name, place.admin1, place.country].filter(Boolean).join(', ') || user.city;

  // Show the location-sharing invite whenever the location came from text
  // (typed city or saved city) rather than a GPS pin. Skip it when a pin
  // was already used this turn, or on the pin-refined follow-up pass.
  const locationCameFromText = !intent.params?.locationPin && !intent.params?._pin_refine;
  const locationOffer = locationCameFromText ? LOCATION_SHARE_FOR_RESULTS : '';

  if (isTemple) {
    // searchTemples/label both key off the SAME resolved overlay category as
    // restaurantDietTag above (via overlayCategoryFor, profiles.js's single
    // source of truth) — not the dropped `community` column, which migration
    // 007 removed from the DB entirely (Phase 2 cleanup).
    const isBaps = overlayCategoryFor(user) === 'baps';
    const results = await searchTemples(isBaps ? 'baps' : null, loc, env, coords);
    if (!results.length) {
      await sendMessage(phone, `I couldn't find any temples in ${loc} right now. Try searching "Jain center ${loc}" on Google Maps, or check jainworld.com${locationOffer}`, env);
    } else {
      const label = isBaps ? 'BAPS mandirs' : 'Jain temples';
      await sendMessage(phone, `Here are some ${label} near ${loc}:\n\n${formatPlaces(results)}\n\nCall ahead to confirm timings${locationOffer}`, env);
    }
  } else {
    const cuisine = intent.params?.cuisine || null;
    const communityTag = restaurantDietTag(user);

    let results;
    if (cuisine) {
      const [r1, r2] = await Promise.all([
        searchRestaurants(`${cuisine} ${communityTag}`, loc, env, coords),
        searchRestaurants(`${cuisine} vegetarian`, loc, env, coords),
      ]);
      const seen = new Set();
      results = [...r1, ...r2].filter(p => {
        const key = (p.displayName?.text || '').toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 5);
    } else {
      results = await searchRestaurants(communityTag, loc, env, coords);
    }

    if (!results.length) {
      await sendMessage(phone, `I couldn't find vegetarian-friendly spots in ${loc} right now. Try a nearby larger city${locationOffer}`, env);
    } else {
      // Disclosure before the location offer — it's about THESE results, the
      // location offer is about finding more of them.
      await sendMessage(phone, `${formatPlaces(results)}${allergyDisclosure(user)}${locationOffer}`, env);
    }
  }

  // Always arm a one-time city pending after restaurant results.
  // If the user shares a location pin (whether or not we showed the invite),
  // the search re-runs near the pin immediately without them having to retype.
  // _pin_refine=true on the stored intent prevents the invite from appearing
  // on the pin-based result, breaking any potential loop.
  if (!intent.params?._pin_refine) {
    const oneTimeIntent = { ...intent, params: { ...intent.params, _pin_refine: true } };
    const rec = serializePending({ need: 'city', intent: oneTimeIntent });
    if (rec) await updateUser(phone, { pending_action: rec }, env);
  }
}

export async function handleRebuildRestaurant(phone, text, user, intent, env) {
  const isTemple = intent.params?.place_type === 'temple';
  return handleCityJourney(phone, text, user, intent, env, {
    name: 'restaurant',
    askCityPrompt: isTemple
      ? `Which city should I search for temples in? (e.g. *San Diego, CA*) — or tap below to share your location for the closest results 📍`
      : `Which city should I find restaurants in? (e.g. *San Diego, CA*) — or tap below to share your location for the closest results 📍`,
    answer: answerRestaurant,
  });
}
