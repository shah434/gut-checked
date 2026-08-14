// ============================================
// profiles.test.js — effectiveRestrictions() → the evaluator's profile input
// (F2 #3b). Also verifies the cross-schema (new/old column) fallback.
// ============================================
import { describe, it, expect } from 'vitest';
import { ancestorsOf } from '../src/watchlist.js';
import { effectiveRestrictions, overlayCategoryFor, hasConfirmedAllergy, hasConfirmedDiet } from '../src/profiles.js';

const catOf = (r, category) => r.restrictions.find((x) => x.category === category);

describe('effectiveRestrictions — disclosure vs verdict mode', () => {
  it('a brand-new user with no confirmation → disclosure mode', () => {
    const r = effectiveRestrictions({ base_diet: 'vegetarian' });
    expect(r.hasProfile).toBe(false);
    expect(r.restrictions).toEqual([]);
    expect(r.profileLabel).toBeNull();
  });

  it('null user → disclosure mode, never throws', () => {
    expect(effectiveRestrictions(null).hasProfile).toBe(false);
  });

  it('a confirmed vegan expands to vegetarian + eggless + vegan', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions.map((x) => x.category).sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
    expect(catOf(r, 'vegan').violatingTags).toContain('honey');
  });

  // 2026-07-25 fix: a user who picked "Vegan" doesn't want to see
  // "Vegetarian, Eggless, Vegan" back at them — display collapses to just
  // the most-specific pick. The underlying restrictions (verdict matching,
  // asserted above) are completely unaffected — this is display-only.
  it('profileLabel collapses to just "Vegan", not its expanded ancestor categories', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.profileLabel).toBe('Vegan');
  });

  it('profileLabel collapsing does not affect an UNRELATED category (Jain doesn\'t extend vegetarian, so both still show)', () => {
    const r = effectiveRestrictions({ base_diet: 'vegetarian', religious_overlay: 'jain' });
    expect(r.profileLabel).toBe('Vegetarian, Jain');
  });

  it('profileLabel collapsing still shows an unrelated personal allergy alongside the collapsed diet', () => {
    const r = effectiveRestrictions({
      base_diet: 'vegan', confirmed_profiles: ['vegan'], restricted_ingredients: [{ tag: 'peanut' }],
    });
    expect(r.profileLabel).toBe('Vegan, Peanut allergy');
  });

  it('eggetarian gets vegetarian flags but NOT the eggless category', () => {
    const r = effectiveRestrictions({ base_diet: 'eggetarian', confirmed_profiles: ['vegetarian'] });
    expect(r.restrictions.map((x) => x.category)).toContain('vegetarian');
    expect(r.restrictions.map((x) => x.category)).not.toContain('eggless');
  });

  // Live bug (2026-07-27): an eggetarian user's verdict said "Suitable for
  // your Vegetarian diet" and "I checked this based on your preferences:
  // Vegetarian, Peanut allergy" — wrong diet name, even though base_diet was
  // correctly 'eggetarian' in the DB (not a KV/Supabase sync issue). Root
  // cause: eggetarian has no watchlist category of its own, so it expands to
  // the 'vegetarian' category for MATCHING purposes (correct), but the label
  // was read straight off that category too, so profileLabel called it
  // "Vegetarian" instead of the user's actual diet.
  it('profileLabel names an eggetarian user "Eggetarian", not "Vegetarian" (2026-07-27 fix)', () => {
    const r = effectiveRestrictions({ base_diet: 'eggetarian', confirmed_profiles: ['eggetarian'] });
    expect(r.profileLabel).toBe('Eggetarian');
  });

  it('an eggetarian user\'s personal allergy still shows alongside the corrected diet label', () => {
    const r = effectiveRestrictions({
      base_diet: 'eggetarian', confirmed_profiles: ['eggetarian'], restricted_ingredients: [{ tag: 'peanut' }],
    });
    expect(r.profileLabel).toBe('Eggetarian, Peanut allergy');
  });

  it('an eggetarian Jain user shows both corrected labels, not the underlying category name', () => {
    const r = effectiveRestrictions({ base_diet: 'eggetarian', religious_overlay: 'jain', confirmed_profiles: ['eggetarian'] });
    expect(r.profileLabel).toBe('Eggetarian, Jain');
  });

  // Regression: a P1-39 staging test picked "Vegan" from the diet picklist,
  // base_diet was correctly written, but the user stayed in disclosure mode
  // on the next scan. Root cause: base_diet ALONE never signals confirmation
  // (its DB default is 'vegetarian' for every user, picked or not) — the
  // picklist handler must ALSO write confirmed_profiles for base-diet-only
  // picks (no religious_overlay). This test locks that contract in place.
  it('base_diet alone (no confirmed_profiles) stays in disclosure mode — the P1-39 bug', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan' });
    expect(r.hasProfile).toBe(false);
  });

  it('base_diet + confirmed_profiles=[base_diet] (the fix) exits disclosure mode with the full expansion', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions.map((x) => x.category).sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
  });

  it('a marker value with no matching CATEGORIES key (non_vegetarian, eggetarian) still exits disclosure mode', () => {
    // DIET_PICK_MAP uses base_diet's own string as the marker for picks with
    // no real watchlist category (Non-vegetarian, Eggetarian) — the array
    // LENGTH is what hasConfirmation checks, not whether addCategory resolves it.
    const r = effectiveRestrictions({ base_diet: 'non_vegetarian', confirmed_profiles: ['non_vegetarian'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions).toEqual([]); // non_vegetarian expands to no restrictions
  });
});

describe('effectiveRestrictions — overlays', () => {
  // The halal category was removed 2026-08-08. A legacy profile still
  // carrying religious_overlay: 'halal' must now resolve to NO overlay
  // category rather than a dangling one. It is not left unprotected: pork,
  // animal_shortening and emulsifier_471_472 moved onto vegetarian, and
  // every halal profile was created with base_diet: 'vegetarian'.
  it('a legacy halal overlay resolves to no category, and does not throw', () => {
    const r = effectiveRestrictions({ religious_overlay: 'halal' });
    expect(catOf(r, 'halal')).toBeUndefined();
  });

  it('pork still blocks for a vegetarian, which is what a legacy halal user has', () => {
    const r = effectiveRestrictions({ confirmed_profiles: ['vegetarian'] });
    expect(catOf(r, 'vegetarian').violatingTags).toContain('pork');
  });

  // 'nong' is a legacy overlay value only (no picker/ask can produce it
  // anymore) — remapped to baps's category so existing stored rows keep
  // working (NONG retirement, 2026-07-23).
  it('a legacy nong overlay resolves through baps\'s category', () => {
    const r = effectiveRestrictions({ religious_overlay: 'nong' });
    expect(catOf(r, 'baps').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic']));
  });

  it('swaminarayan maps to baps, which carries onion/garlic directly (no shared parent category anymore)', () => {
    const r = effectiveRestrictions({ religious_overlay: 'swaminarayan' });
    expect(catOf(r, 'baps')).toBeDefined();
    expect(catOf(r, 'baps').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic']));
  });

  it('jain overlay adds the jain watchlist restriction (Jain migration Phase 3 — no more legacy prose engine)', () => {
    // overlay_strictness is still PASSED here on purpose: real rows in prod
    // still carry a value from before the migrations. It must simply be
    // ignored — `strictness` came off the profile contract 2026-07-28 with
    // strictness.js, and nothing reads the column anymore.
    const r = effectiveRestrictions({ religious_overlay: 'jain', overlay_strictness: 'moderate' });
    expect(r.strictness).toBeUndefined();
    expect(catOf(r, 'jain')).toBeDefined();
    // onion/garlic are tagged directly onto 'jain' now (no shared 'nong' parent).
    expect(catOf(r, 'jain').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic', 'potato']));
    expect(r.hasProfile).toBe(true);
    // base_diet defaults to 'vegetarian', so the label picks up both.
    expect(r.profileLabel).toBe('Vegetarian, Jain');
  });

  it('a jain ingredient_overrides allow entry is exposed on overrides, not subtracted from violatingTags', () => {
    // evaluateWithProfile (verdict-eval.js) applies 'allow' overrides at the
    // ingredient-tag level directly — effectiveRestrictions just surfaces them.
    const r = effectiveRestrictions({
      religious_overlay: 'jain',
      overlay_strictness: 'flex',
      ingredient_overrides: [{ tag: 'potato', action: 'allow' }],
    });
    expect(r.overrides.potato).toBe('allow');
    expect(catOf(r, 'jain').violatingTags).toContain('potato');
  });
});

describe('effectiveRestrictions — confirmed profiles, restricted ingredients, overrides', () => {
  it('a confirmed peanut-allergy profile adds the peanut category', () => {
    const r = effectiveRestrictions({ confirmed_profiles: ['peanut'] });
    expect(catOf(r, 'peanut').violatingTags).toContain('peanut');
  });

  it('a restricted_ingredient becomes a single-tag restriction', () => {
    const r = effectiveRestrictions({ restricted_ingredients: [{ tag: 'sesame', source: 'soft_ask' }] });
    expect(r.restrictions.some((x) => x.violatingTags.includes('sesame'))).toBe(true);
  });

  // honey is a documented Jain variance point, so this user is entitled to
  // hold the allow — see the permission test below for the case where they
  // aren't.
  it('ingredient_overrides populate the overrides map; block adds a restriction', () => {
    const r = effectiveRestrictions({
      confirmed_profiles: ['vegan'],
      religious_overlay: 'jain',
      ingredient_overrides: [
        { tag: 'honey', action: 'allow' },
        { tag: 'carmine', action: 'block' },
      ],
    });
    expect(r.overrides).toEqual({ honey: 'allow', carmine: 'block' });
    expect(r.restrictions.some((x) => x.violatingTags.includes('carmine'))).toBe(true);
  });

  // An 'allow' the user was never entitled to hold must not take effect
  // (2026-07-27). Enforcing canUnflag only at write time let an override
  // outlive the profile that authorized it, so the tag kept being cleared on
  // every scan and was unremovable because no picker listed it either.
  //
  // The original case here was a BAPS→Jain switch leaving a stale onion
  // allow. That exact case is gone as of 2026-08-14 — Jain now varies onion
  // and garlic too, so there is no longer a tag BAPS varies and Jain does
  // not. The RULE is unchanged and still worth enforcing, so it is tested
  // against a Jain rule that genuinely stayed non-negotiable.
  it('drops an allow override the user is not entitled to hold', () => {
    const stale = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'hing_compounded', action: 'allow', source: 'variance_ask' }],
    };
    expect(effectiveRestrictions(stale).overrides).toEqual({});
    expect(effectiveRestrictions(stale).restrictions.some((x) => x.violatingTags.includes('hing_compounded'))).toBe(true);
  });

  it('honours an allow override for a variance point the overlay DOES vary', () => {
    const entitled = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'onion', action: 'allow', source: 'variance_ask' }],
    };
    expect(effectiveRestrictions(entitled).overrides).toEqual({ onion: 'allow' });
    expect(effectiveRestrictions({ ...entitled, religious_overlay: 'swaminarayan' }).overrides)
      .toEqual({ onion: 'allow' });
  });

  // A rule the user added themselves is theirs to allow, whatever their
  // overlay — the other half of canUnflag.
  it('keeps an allow override for a tag the user personally restricted', () => {
    const r = effectiveRestrictions({
      restricted_ingredients: [{ tag: 'peanut' }],
      ingredient_overrides: [{ tag: 'peanut', action: 'allow' }],
    });
    expect(r.overrides).toEqual({ peanut: 'allow' });
  });

  it('an unknown tag in restricted_ingredients is ignored, never invented', () => {
    const r = effectiveRestrictions({ restricted_ingredients: [{ tag: 'not_a_real_tag' }], confirmed_profiles: ['peanut'] });
    expect(r.restrictions.some((x) => x.category === 'tag:not_a_real_tag')).toBe(false);
  });

  // Live bug: "Done — peanut unflagged" was immediately followed, in the
  // SAME reissued verdict, by "I checked this based on your preferences:
  // ... Peanut allergy" — applyUnflag (pending-registry.js) unflags a
  // restricted_ingredients tag by adding an 'allow' override, WITHOUT
  // removing it from restricted_ingredients itself. verdict-eval.js already
  // respects that override for the actual safety check, but profileLabel
  // didn't, so the "unflagged" tag kept showing up in the very next message.
  it('a restricted_ingredients tag overridden to allow is dropped from profileLabel/restrictions', () => {
    const r = effectiveRestrictions({
      base_diet: 'vegan',
      confirmed_profiles: ['vegan'],
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }],
      ingredient_overrides: [{ tag: 'peanut', action: 'allow' }],
    });
    expect(r.profileLabel).not.toMatch(/peanut/i);
    expect(r.restrictions.some((x) => x.violatingTags.includes('peanut'))).toBe(false);
    // sesame (still flagged, no override) must still show
    expect(r.profileLabel).toMatch(/sesame/i);
    expect(r.restrictions.some((x) => x.violatingTags.includes('sesame'))).toBe(true);
  });
});

describe('hasConfirmedAllergy — one-time "got allergies?" hint gate (profiling audit, 2026-07-24)', () => {
  it('false for a brand-new user', () => {
    expect(hasConfirmedAllergy({})).toBe(false);
    expect(hasConfirmedAllergy(null)).toBe(false);
  });

  it('true once a real allergy category is confirmed', () => {
    expect(hasConfirmedAllergy({ confirmed_profiles: ['peanut'] })).toBe(true);
    expect(hasConfirmedAllergy({ confirmed_profiles: ['shellfish'] })).toBe(true);
    expect(hasConfirmedAllergy({ confirmed_profiles: ['gluten_free'] })).toBe(true);
  });

  it('true when a real allergy tag was added as a personal restriction, not just a confirmed category', () => {
    expect(hasConfirmedAllergy({ restricted_ingredients: [{ tag: 'sesame' }] })).toBe(true);
  });

  // The trap this function exists to avoid: egg/dairy tags are ALLERGY
  // tier now, so a vegan's ordinary restriction chain (eggless + dairy_free
  // + vegan) carries allergy-tier tags too — but that user never confirmed
  // an actual egg/dairy allergy. A naive "any allergy-tier tag in
  // profile.restrictions" check would wrongly mark every vegan as already
  // covered and silently suppress their allergy invite forever.
  it('false for a vegan whose restriction chain incidentally carries allergy-tier egg/dairy tags', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.restrictions.some((x) => x.violatingTags.includes('egg'))).toBe(true); // proves the trap is real
    expect(hasConfirmedAllergy({ base_diet: 'vegan', confirmed_profiles: ['vegan'] })).toBe(false);
  });

  it('false for a Jain user (religious restriction, not an allergy)', () => {
    expect(hasConfirmedAllergy({ religious_overlay: 'jain' })).toBe(false);
  });
});

describe('overlayCategoryFor', () => {
  it('resolves jain and swaminarayan (BAPS) to their own variance-point-carrying categories', () => {
    expect(overlayCategoryFor({ religious_overlay: 'jain' })).toBe('jain');
    expect(overlayCategoryFor({ religious_overlay: 'swaminarayan' })).toBe('baps');
  });

  it('resolves legacy nong/satvik to baps; halal no longer maps anywhere', () => {
    expect(overlayCategoryFor({ religious_overlay: 'nong' })).toBe('baps');
    expect(overlayCategoryFor({ religious_overlay: 'satvik' })).toBe('baps');
    // Dropped from OVERLAY_CATEGORY 2026-08-08 with the category itself.
    expect(overlayCategoryFor({ religious_overlay: 'halal' })).toBeNull();
  });

  it('returns null for no overlay / no user, never throws', () => {
    expect(overlayCategoryFor({})).toBeNull();
    expect(overlayCategoryFor(null)).toBeNull();
    expect(overlayCategoryFor(undefined)).toBeNull();
  });
});

// ============================================
// profileParts (2026-07-27) — the identity/avoid split behind the verdict's
// "🔍 Checked as: Vegetarian · no peanut" line.
//
// The classification can only be made HERE, because it turns on who put the
// restriction there: a category reached via base_diet or the overlay is an
// identity the user chose; anything else is something they asked to avoid.
// Downstream that information is gone, and guessing from the label text is
// how you end up rendering "no Vegetarian".
// ============================================
describe('effectiveRestrictions — profileParts', () => {
  const partsOf = (user) => effectiveRestrictions(user).profileParts
    .map((p) => `${p.kind}:${p.label}`);

  it('marks the base diet as an identity', () => {
    expect(partsOf({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] }))
      .toEqual(['identity:Vegetarian']);
  });

  it('marks the religious overlay as an identity, alongside the base diet', () => {
    expect(partsOf({ base_diet: 'vegetarian', religious_overlay: 'jain' }))
      .toEqual(expect.arrayContaining(['identity:Vegetarian', 'identity:Jain']));
  });

  it('marks a confirmed allergy as an avoidance, not an identity', () => {
    const parts = partsOf({
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian', 'peanut'],
    });
    expect(parts).toContain('identity:Vegetarian');
    expect(parts).toContain('avoid:Peanut allergy');
  });

  it('marks a personal ingredient rule as an avoidance', () => {
    const parts = partsOf({
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: ['onion'],
    });
    // Humanised, not the raw tag id (2026-07-27) — 'garlic' beside
    // 'Vegetarian' read as a typo, and 'milk_solids' showed its underscore.
    expect(parts).toContain('avoid:Onion');
  });

  it('respects the same display collapsing as profileLabel — Vegan is one part, not three', () => {
    const user = { base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'] };
    const { profileLabel, profileParts } = effectiveRestrictions(user);
    expect(profileParts).toHaveLength(1);
    expect(profileParts[0]).toEqual({ label: 'Vegan', kind: 'identity' });
    // And it stays in lock-step with the flat label the profile view uses.
    expect(profileParts.map((p) => p.label).join(', ')).toBe(profileLabel);
  });

  it('carries the eggetarian display override, so it is not labelled Vegetarian', () => {
    const parts = partsOf({ base_diet: 'eggetarian', confirmed_profiles: ['vegetarian'] });
    expect(parts).toEqual(['identity:Eggetarian']);
  });

  it('is empty in disclosure mode', () => {
    expect(effectiveRestrictions({}).profileParts).toEqual([]);
    expect(effectiveRestrictions(null).profileParts).toEqual([]);
  });

  it('labels and order match profileLabel exactly', () => {
    // profileParts must never become a second, drifting opinion about what
    // the user's profile IS — it is profileLabel plus a classification.
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      confirmed_profiles: ['vegetarian', 'peanut'],
      restricted_ingredients: ['onion'],
    };
    const { profileLabel, profileParts } = effectiveRestrictions(user);
    expect(profileParts.map((p) => p.label).join(', ')).toBe(profileLabel);
  });
});

// ============================================
// hasConfirmedDiet + the 'default' profileParts kind (2026-07-28).
//
// base_diet's DB default is 'vegetarian' for EVERY user, picked or not. Once
// any other confirmation landed (a tapped allergy), effectiveRestrictions
// expanded that default into real restrictions AND labelled them an identity
// — so the verdict told someone who never mentioned a diet that a product was
// "Suitable for your Vegetarian diet".
//
// The rules are deliberately unchanged by the fix: only the KIND moves, so
// nobody loses protection they had yesterday.
// ============================================
describe('hasConfirmedDiet', () => {
  it('is false for a user carrying only base_diet’s DB default', () => {
    expect(hasConfirmedDiet({ base_diet: 'vegetarian' })).toBe(false);
  });

  it('is false when the only confirmation is an allergy', () => {
    expect(hasConfirmedDiet({ base_diet: 'vegetarian', confirmed_profiles: ['peanut'] })).toBe(false);
  });

  it('is true once a diet identity is in confirmed_profiles', () => {
    expect(hasConfirmedDiet({ base_diet: 'vegan', confirmed_profiles: ['vegan'] })).toBe(true);
  });

  it('is true for an overlay pick, which writes no diet identity of its own', () => {
    expect(hasConfirmedDiet({ base_diet: 'vegetarian', religious_overlay: 'jain' })).toBe(true);
  });

  it('is false, never throws, for null', () => {
    expect(hasConfirmedDiet(null)).toBe(false);
  });
});

describe('profileParts kind — identity vs default', () => {
  const partFor = (user, label) =>
    effectiveRestrictions(user).profileParts.find((p) => p.label === label);

  it('an unpicked base diet is "default", not "identity"', () => {
    expect(partFor({ confirmed_profiles: ['peanut'] }, 'Vegetarian').kind).toBe('default');
  });

  it('a PICKED base diet stays "identity"', () => {
    expect(partFor({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] }, 'Vegetarian').kind)
      .toBe('identity');
  });

  it('an overlay pick keeps its base diet an identity too', () => {
    expect(partFor({ base_diet: 'vegetarian', religious_overlay: 'jain' }, 'Vegetarian').kind)
      .toBe('identity');
  });

  it('the allergy itself is still an avoidance either way', () => {
    expect(partFor({ confirmed_profiles: ['peanut'] }, 'Peanut allergy').kind).toBe('avoid');
  });

  // The safety half of the fix: kind changed, rules did not.
  it('keeps every vegetarian restriction for an unpicked base diet', () => {
    const r = effectiveRestrictions({ confirmed_profiles: ['peanut'] });
    expect(r.restrictions.some((x) => x.category === 'vegetarian')).toBe(true);
    expect(catOf(r, 'vegetarian').violatingTags).toContain('gelatin');
  });
});

// ============================================
// Vegetarian means no egg (2026-08-12)
//
// The picker offered "Vegetarian" and "Eggetarian" as separate choices while
// both resolved to the same rules, so the choice did nothing and someone who
// picked Vegetarian got ✅ on a biscuit containing egg solids.
// ============================================
describe('the Vegetarian / Eggetarian distinction is real', () => {
  const forbids = (diet, tag) => effectiveRestrictions({
    base_diet: diet, confirmed_profiles: [diet], restricted_ingredients: [], ingredient_overrides: {},
  }).restrictions.some((r) => (r.violatingTags || []).includes(tag));

  it('Vegetarian forbids egg', () => {
    expect(forbids('vegetarian', 'egg')).toBe(true);
  });

  it('Eggetarian does not — that is the only thing separating them', () => {
    expect(forbids('eggetarian', 'egg')).toBe(false);
  });

  it('both still forbid meat, and neither forbids dairy', () => {
    for (const d of ['vegetarian', 'eggetarian']) {
      expect(forbids(d, 'gelatin'), d).toBe(true);
      expect(forbids(d, 'milk_solids'), d).toBe(false);
    }
  });

  it('Vegan forbids all three', () => {
    for (const t of ['egg', 'gelatin', 'milk_solids']) expect(forbids('vegan', t), t).toBe(true);
  });

  it('a vegetarian reads as "Vegetarian", not "Vegetarian, Eggless"', () => {
    // True but redundant, and it invites "wait, are those different?".
    const p = effectiveRestrictions({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] });
    expect(p.profileLabel).toBe('Vegetarian');
    expect(p.profileParts.filter((x) => x.kind === 'identity')).toHaveLength(1);
  });

  it('eggless stays OUT of the category graph, or eggetarian would inherit it', () => {
    // Why BASE_DIET_CATEGORIES hand-writes it instead of using `extends`.
    expect(ancestorsOf('vegetarian')).not.toContain('eggless');
  });
});
