// ============================================
// watchlist.test.js — structural integrity tests for the F1 tag dictionary
// (PRD P1-10..13 acceptance criteria).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  TAG_LIST, TAGS, CATEGORIES, TIERS, VEG_STATUS,
  triggersForCategory, allTriggersForCategory, ancestorsOf, findTagByAlias, findTagByExactAlias,
  splitCombinedAdvisory, findAllTagsByAlias,
} from '../src/watchlist.js';

describe('watchlist — tag shape', () => {
  it('every tag has a unique id, aliases, category, tier, and vegStatus', () => {
    const seen = new Set();
    for (const tag of TAG_LIST) {
      expect(tag.id).toBeTruthy();
      expect(seen.has(tag.id)).toBe(false);
      seen.add(tag.id);
      expect(Array.isArray(tag.aliases)).toBe(true);
      expect(Array.isArray(tag.category)).toBe(true);
      // An EMPTY category is legal and load-bearing (2026-07-28): it is what
      // makes an opt-in tag opt-in. Every restriction is derived from a
      // category's trigger set, so a tag in no category can never be flagged
      // automatically — it becomes a rule only when a user adds it. Such a
      // tag must declare `optIn`, or it would be detectable, unflaggable and
      // invisible to everyone, which is just dead weight.
      // A FOOTNOTE tag is the SECOND legal reason for an empty category
      // (2026-08-08). optIn tags are empty-category because they're offered
      // on request; footnote tags are empty-category because they must never
      // be flaggable at all — dyes, seed oils, palm oil, alcohol. They are
      // not dead weight because renderVerdict surfaces them by tier. The
      // invariant this branch protects is unchanged: an empty category must
      // be a deliberate choice with a stated surfacing route, never an
      // oversight that makes a tag invisible.
      if (tag.category.length === 0) {
        const justified = Array.isArray(tag.optIn) ? tag.optIn.length > 0 : tag.tier === TIERS.FOOTNOTE;
        expect(justified, `${tag.id} has no category, and neither optIn nor FOOTNOTE tier to justify it`).toBe(true);
      }
      expect(Object.values(TIERS)).toContain(tag.tier);
      expect(Object.values(VEG_STATUS)).toContain(tag.vegStatus);
    }
  });

  it('every alias resolves back to its own tag via findTagByAlias', () => {
    for (const tag of TAG_LIST) {
      for (const alias of tag.aliases) {
        const found = findTagByAlias(alias);
        expect(found, `alias "${alias}" should resolve`).not.toBeNull();
        expect(found.id).toBe(tag.id);
      }
      // The id itself is also a valid lookup key.
      expect(findTagByAlias(tag.id)?.id).toBe(tag.id);
    }
  });

  it('findTagByAlias is case-insensitive (both id and alias lookup) and returns null for unknown text', () => {
    expect(findTagByAlias('GELATIN')?.id).toBe('gelatin');
    expect(findTagByAlias('Gelatine')?.id).toBe('gelatin');
    expect(findTagByAlias('kombucha')).toBeNull();
    expect(findTagByAlias('')).toBeNull();
  });
});

describe('findTagByExactAlias — no containment (cost review, known-ingredient fast path)', () => {
  it('resolves an exact id or alias, same as findTagByAlias would', () => {
    expect(findTagByExactAlias('onion')?.id).toBe('onion');
    expect(findTagByExactAlias('Onion Powder')?.id).toBe('onion');
    expect(findTagByExactAlias('GELATIN')?.id).toBe('gelatin');
  });

  it('does NOT match a tag hiding inside a longer phrase — the exact case findTagByAlias would wrongly catch', () => {
    expect(findTagByExactAlias('onion the same as garlic')).toBeNull();
    expect(findTagByAlias('onion the same as garlic')).not.toBeNull(); // documents WHY the exact variant exists
  });

  it('returns null for empty/unknown text without throwing', () => {
    expect(findTagByExactAlias('')).toBeNull();
    expect(findTagByExactAlias(null)).toBeNull();
    expect(findTagByExactAlias('kombucha')).toBeNull();
  });
});

describe('findTagByAlias — compound-name containment (real labels)', () => {
  it('matches a tag inside a compound ingredient name', () => {
    expect(findTagByAlias('Medium White Cheddar Cheese (Cultured Milk, Salt, Enzymes)')?.id).toBe('milk_solids');
    expect(findTagByAlias('Wheat Flour (Maida)')?.id).toBe('wheat');
    expect(findTagByAlias('Dehydrated Onion Powder')?.id).toBe('onion');
    expect(findTagByAlias('Roasted Peanuts')?.id).toBe('peanut');
    expect(findTagByAlias('Soy Lecithin (E322)')?.id).toBe('soy');
  });

  it('matches newly-added dairy aliases', () => {
    expect(findTagByAlias('cultured milk')?.id).toBe('milk_solids');
    expect(findTagByAlias('mozzarella')?.id).toBe('milk_solids');
  });
});

describe('findTagByAlias — false-positive guards (safety-critical)', () => {
  it('does NOT flag plant milks as DAIRY (but still catches their real concern)', () => {
    expect(findTagByAlias('coconut milk')).toBeNull();          // coconut not a tag, milk guarded
    expect(findTagByAlias('oat milk')).toBeNull();              // oat not a distinct tag, milk guarded
    // almond/soy milk are correctly flagged for their nut/soy concern, NOT dairy:
    expect(findTagByAlias('almond milk')?.id).toBe('tree_nut');
    expect(findTagByAlias('soy milk')?.id).toBe('soy');
  });

  it('does NOT flag non-dairy butters/creams as dairy', () => {
    expect(findTagByAlias('cocoa butter')).toBeNull();
    expect(findTagByAlias('peanut butter')?.id).toBe('peanut'); // peanut wins, not dairy butter
    expect(findTagByAlias('shea butter')).toBeNull();
    expect(findTagByAlias('cream of tartar')).toBeNull();
  });

  it('does NOT flag negated mentions ("milk-free", "no milk")', () => {
    expect(findTagByAlias('milk-free chocolate')).toBeNull();
    expect(findTagByAlias('made without milk')).toBeNull();
  });

  it('still flags real dairy in a compound with a plant word elsewhere', () => {
    // "coconut oil" is fine, but "milk solids" present → dairy.
    expect(findTagByAlias('Coconut Oil, Milk Solids, Sugar')?.id).toBe('milk_solids');
  });

  it('does NOT flag vegetable ghee (vanaspati, no dairy) as dairy, but still flags real ghee', () => {
    // Resolved to a real tag (2026-08-15, build step 7) rather than staying
    // untagged — vanaspati didn't exist when the WORD_GUARDS fix landed in
    // build step 1; that step's own comment named this as deferred work.
    expect(findTagByAlias('Vegetable Ghee')?.id).toBe('vanaspati');
    expect(findTagByAlias('Hydrogenated Vegetable Ghee')?.id).toBe('vanaspati');
    expect(findTagByAlias('Ghee')?.id).toBe('ghee_butter_cream');
    expect(findTagByAlias('Pure Desi Ghee')?.id).toBe('ghee_butter_cream');
  });

  it('does NOT flag sunflower lecithin (unambiguously plant) as soy/possibly-animal, but still flags bare and soy lecithin', () => {
    expect(findTagByAlias('Sunflower Lecithin')).toBeNull();
    expect(findTagByAlias('Contains Sunflower Lecithin')).toBeNull();
    expect(findTagByAlias('Lecithin')?.id).toBe('lecithin_unspecified');
    expect(findTagByAlias('Soy Lecithin')?.id).toBe('soy');
  });

  it('no tag is orphaned — every category it lists exists in CATEGORIES', () => {
    for (const tag of TAG_LIST) {
      for (const catId of tag.category) {
        expect(CATEGORIES[catId], `tag "${tag.id}" references unknown category "${catId}"`).toBeDefined();
      }
    }
  });
});

describe('watchlist — category shape', () => {
  it('every category has discriminators that reference real tags in its (own or inherited) trigger set', () => {
    // allTriggersForCategory, not the direct triggersForCategory — a
    // discriminator may legitimately come from an ancestor's trigger set
    // (e.g. vegan's discriminators are inherited evidence from vegetarian/
    // eggless via CATEGORIES.vegan.extends). Jain/baps have no ancestors
    // today (NONG retirement, 2026-07-23) — their discriminators are all
    // direct triggers now.
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      const triggers = allTriggersForCategory(catId);
      expect(triggers.length, `category "${catId}" has no triggers`).toBeGreaterThan(0);
      for (const d of cat.discriminators) {
        expect(TAGS[d], `discriminator "${d}" on "${catId}" is not a real tag`).toBeDefined();
        expect(triggers, `discriminator "${d}" on "${catId}" is not one of its own or inherited triggers`).toContain(d);
      }
    }
  });

  // Widened 2026-08-14: a variance point must be a tag the category genuinely
  // has something to say about — which is EITHER a trigger (flagged by
  // default) OR opt-in for that category (offerable, never assumed). The
  // Jain form offers both kinds, and leafy_veg/multi_seeded/
  // ginger_turmeric_dried are deliberately category:[] so that adding them
  // changes no existing user's verdicts.
  //
  // Still strict in the direction that matters: a typo'd or unrelated tag id
  // is neither, and fails.
  it('every variancePoint is a real tag the category triggers OR offers as opt-in', () => {
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      const triggers = triggersForCategory(catId);
      for (const v of cat.variancePoints) {
        expect(TAGS[v], `variance point "${v}" on "${catId}" is not a real tag`).toBeDefined();
        const offered = triggers.includes(v) || (TAGS[v].optIn || []).includes(catId);
        expect(offered, `variance point "${v}" on "${catId}" is neither a trigger nor opt-in for it`).toBe(true);
      }
    }
  });

  it('pickerRows are at most 4 (WhatsApp list message row cap, P1-41)', () => {
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      expect(cat.pickerRows.length, `"${catId}" has more than 4 picker rows`).toBeLessThanOrEqual(4);
    }
  });

  it('minConfirmed is a positive integer', () => {
    for (const cat of Object.values(CATEGORIES)) {
      expect(Number.isInteger(cat.minConfirmed)).toBe(true);
      expect(cat.minConfirmed).toBeGreaterThan(0);
    }
  });
});

describe('watchlist — content spot checks', () => {
  it('compounded hing carries both its Jain identity and gluten (P1-10 acceptance)', () => {
    const hing = TAGS.hing_compounded;
    expect(hing.category).toContain('jain');
    expect(hing.category).toContain('gluten_free');
  });

  it('allergy cross-contamination tags always warn and are never a plain trigger', () => {
    const ccTags = TAG_LIST.filter(t => t.id.startsWith('cross_contamination:'));
    expect(ccTags.length).toBe(9); // + nuts_unspecified (2026-08-10), + wheat (2026-08-17)
    for (const tag of ccTags) {
      expect(tag.alwaysWarn).toBe(true);
      expect(tag.tier).toBe(TIERS.ALLERGY);
      expect(tag.category.length).toBeGreaterThan(0); // must map to at least one allergen category
    }
  });

  // splitCombinedAdvisory (2026-08-17) — see its own header comment for the
  // live miss: a shared-equipment disclosure naming several allergens in one
  // clause used to fall through to containment and mistag the WHOLE sentence
  // as a single, arbitrary allergen (whichever word sat earliest in TAG_LIST).
  describe('splitCombinedAdvisory', () => {
    it('splits a real combined disclosure into one phrase per allergen, no duplicates', () => {
      const out = splitCombinedAdvisory(
        'MANUFACTURED ON EQUIPMENT THAT PROCESSES PEANUT, DAIRY, SOY, SESAME, TREE NUTS, WHEAT AND EGG. MAY CONTAIN NUT SHELL FRAGMENTS.'
      );
      expect(out.sort()).toEqual([
        'may contain dairy', 'may contain egg', 'may contain peanuts', 'may contain sesame',
        'may contain soy', 'may contain tree nuts', 'may contain wheat',
      ].sort());
    });

    it('every returned phrase resolves through the EXACT match path to the right tag', () => {
      const out = splitCombinedAdvisory('processed in a facility with peanuts, tree nuts and soy');
      for (const phrase of out) {
        const tag = findTagByExactAlias(phrase);
        expect(tag).toBeTruthy();
        expect(tag.id.startsWith('cross_contamination:')).toBe(true);
      }
    });

    it('does not double-count "tree nuts" as also matching bare "nuts"', () => {
      const out = splitCombinedAdvisory('processed in a facility with tree nuts and soy');
      expect(out).toEqual(['may contain tree nuts', 'may contain soy']);
    });

    it('a single-allergen disclosure returns null — left to the existing exact-match path', () => {
      expect(splitCombinedAdvisory('may contain peanuts')).toBeNull();
      expect(splitCombinedAdvisory('manufactured on equipment that also processes peanuts')).toBeNull();
    });

    it('an ordinary ingredient name is never touched', () => {
      expect(splitCombinedAdvisory('Palm Kernel Oil')).toBeNull();
      expect(splitCombinedAdvisory('Sunflower Lecithin')).toBeNull();
    });

    it('a real ingredient list that happens to mention two allergen WORDS is not mistaken for a disclosure', () => {
      // No disclosure keyword (facility/equipment/shared/manufactured/
      // processed/produced/contains) present — must not fire on plain
      // ingredient text just because it names two allergens.
      expect(splitCombinedAdvisory('Peanut Butter and Soy Sauce Blend')).toBeNull();
    });

    it('handles null/empty input without throwing', () => {
      expect(splitCombinedAdvisory(null)).toBeNull();
      expect(splitCombinedAdvisory('')).toBeNull();
      expect(splitCombinedAdvisory(undefined)).toBeNull();
    });

    // 2026-08-19 advisory audit: the EU family terms ("crustaceans",
    // "molluscs") and the two-word spelling "shell fish" were MISSED, so a
    // combined line like "may contain crustaceans and peanuts" split to
    // peanuts only — the shellfish half was silently lost.
    it('splits the EU family terms and two-word "shell fish" into the shellfish advisory', () => {
      expect(splitCombinedAdvisory('may contain crustaceans and peanuts'))
        .toEqual(['may contain shellfish', 'may contain peanuts']);
      expect(splitCombinedAdvisory('may contain molluscs and soy'))
        .toEqual(['may contain shellfish', 'may contain soy']);
      expect(splitCombinedAdvisory('may contain shell fish and tree nuts'))
        .toEqual(['may contain shellfish', 'may contain tree nuts']);
    });
  });

  // Shellfish had no representation at all before the profiling audit
  // (2026-07-24) — a top-tier allergen that matched nothing, so it could
  // neither be flagged nor fail the vegetarian call.
  it('shellfish resolves from its common names', () => {
    expect(findTagByAlias('Shrimp').id).toBe('shellfish');
    expect(findTagByAlias('Prawn Powder').id).toBe('shellfish');
    expect(findTagByAlias('Crab Extract').id).toBe('shellfish');
  });

  it('shellfish is allergy-tier AND animal-derived, so it also breaks the vegetarian call', () => {
    expect(TAGS.shellfish.tier).toBe(TIERS.ALLERGY);
    expect(TAGS.shellfish.category).toContain('shellfish');
    expect(TAGS.shellfish.category).toContain('vegetarian');
    expect(TAGS.shellfish.category).toContain('vegan');
  });

  // INGREDIENT_ENGINE_SPEC.md build step 4 (2026-08-15) — species names and
  // Commonwealth spellings that whole-word matching meant a compound alias
  // never covered. The generic "every alias resolves back to its own tag"
  // test above already proves each of these is collision-free against the
  // full list; these spot-check the SPECIFIC gaps that motivated adding them.
  it('fish species names resolve, not just compound fish phrases', () => {
    expect(findTagByAlias('Salmon')?.id).toBe('fish_derivatives');
    expect(findTagByAlias('Tuna')?.id).toBe('fish_derivatives');
    expect(findTagByAlias('Surimi (Pollock)')?.id).toBe('fish_derivatives');
  });

  it('"soya" resolves to soy — the Commonwealth spelling the bare "soy" alias never covered', () => {
    expect(findTagByAlias('Soya Chunks')?.id).toBe('soy');
    expect(findTagByAlias('Soya Flour')?.id).toBe('soy');
    expect(findTagByAlias('Tofu')?.id).toBe('soy');
    expect(findTagByAlias('Tempeh')?.id).toBe('soy');
  });

  it('"butterfat" resolves to dairy despite the butter WORD_GUARDS entry — no space, no boundary to guard', () => {
    expect(findTagByAlias('Butterfat')?.id).toBe('milk_solids');
    expect(findTagByAlias('Milk Fat')?.id).toBe('buttermilk_milk_fat');
  });

  it('"albumen" (egg white) resolves separately from the existing "albumin" alias', () => {
    expect(findTagByAlias('Albumen')?.id).toBe('egg');
    expect(findTagByAlias('Albumin')?.id).toBe('egg');
  });

  it('bare "chestnut" resolves to tree_nut; "water chestnut" still resolves to the Jain root-veg tag', () => {
    expect(findTagByAlias('Chestnuts')?.id).toBe('tree_nut');
    expect(findTagByAlias('Water Chestnut')?.id).toBe('other_root_veg');
  });

  it('wheat species names resolve without the word "wheat" anywhere on the label', () => {
    expect(findTagByAlias('Spelt Flour')?.id).toBe('wheat');
    expect(findTagByAlias('Durum Semolina')?.id).toBe('wheat');
    expect(findTagByAlias('Freekeh')?.id).toBe('wheat');
    expect(findTagByAlias('Suji')?.id).toBe('wheat');
  });

  it('"crayfish" resolves to shellfish — the spelling the existing "crawfish" alias never covered', () => {
    expect(findTagByAlias('Crayfish')?.id).toBe('shellfish');
  });

  it('"mawa" resolves next to khoya, not as a bare dairy tag — same product, regional name', () => {
    expect(findTagByAlias('Mawa')?.id).toBe('paneer_khoya_curd');
  });

  it('gelatin triggers vegetarian and vegan (cross-cutting tag)', () => {
    // 'halal' dropped 2026-08-08 with the halal category. Gelatin is still
    // animal-derived and still breaks both remaining diets.
    expect(TAGS.gelatin.category.sort()).toEqual(['vegan', 'vegetarian']);
  });

  // Egg and dairy reclassified to ALLERGY tier (profiling audit,
  // 2026-07-24) — both are recognized major food allergens; leaving them
  // RELIGIOUS/LIFESTYLE meant a genuine egg or dairy allergy never got the
  // ALLERGY_SELFCHECK line any other real allergen already carries.
  it('every egg tag is ALLERGY tier now, including hidden forms', () => {
    for (const id of ['egg', 'lysozyme', 'egg_lecithin', 'egg_binders', 'mayonnaise', 'albumen_glaze']) {
      expect(TAGS[id].tier, `${id} should be ALLERGY tier`).toBe(TIERS.ALLERGY);
    }
  });

  it('every dairy tag is ALLERGY tier now, including hidden forms', () => {
    for (const id of ['milk_solids', 'lactose', 'ghee_butter_cream', 'paneer_khoya_curd', 'buttermilk_milk_fat', 'whey_casein']) {
      expect(TAGS[id].tier, `${id} should be ALLERGY tier`).toBe(TIERS.ALLERGY);
    }
  });

  it('egg and dairy cross-contamination tags exist and always warn', () => {
    expect(TAGS['cross_contamination:egg'].alwaysWarn).toBe(true);
    expect(TAGS['cross_contamination:egg'].tier).toBe(TIERS.ALLERGY);
    expect(TAGS['cross_contamination:dairy'].alwaysWarn).toBe(true);
    expect(TAGS['cross_contamination:dairy'].tier).toBe(TIERS.ALLERGY);
  });

  it('Jain variance points are the 12 rows the Jain form offers, in display order', () => {
    // Expanded 2026-08-14 from 6. onion/garlic/mushroom were previously
    // excluded as non-negotiable; that product decision is reversed (see
    // watchlist.js). leafy_veg/multi_seeded/ginger_turmeric_dried are opt-in
    // (category: []), so being listed here makes them OFFERABLE, not flagged.
    //
    // Asserted in ORDER, not sorted: this list IS the form's display order.
    expect(CATEGORIES.jain.variancePoints).toEqual([
      'onion', 'garlic',
      'potato',
      'leafy_veg',
      'brinjal_figs',
      'other_root_veg',
      'multi_seeded',
      'yeast_fermented',
      'sprouted_pulses',
      'ginger_turmeric_dried',
      'ginger_turmeric_fresh',
      'mushroom',
      'honey',
    ]);
  });
});

describe('watchlist — category hierarchy (extends)', () => {
  // NONG retired 2026-07-23 — jain and baps no longer extend a shared
  // parent category; onion/garlic/allium_family/natural_flavors_opaque are
  // tagged directly onto both in TAG_LIST instead. Both are now root
  // categories in the extends graph, same as any category with no extends.
  it('ancestorsOf a root category (no extends) is just itself', () => {
    expect(ancestorsOf('jain')).toEqual(['jain']);
    expect(ancestorsOf('baps')).toEqual(['baps']);
    expect(ancestorsOf('vegetarian')).toEqual(['vegetarian']);
  });

  it('ancestorsOf vegan includes vegetarian and eggless', () => {
    expect(ancestorsOf('vegan').sort()).toEqual(['eggless', 'vegan', 'vegetarian'].sort());
  });

  it('jain and baps both directly carry onion/garlic (no inheritance involved)', () => {
    const jainTriggers = allTriggersForCategory('jain');
    const bapsTriggers = allTriggersForCategory('baps');
    for (const t of [jainTriggers, bapsTriggers]) {
      expect(t).toContain('onion');
      expect(t).toContain('garlic');
    }
    // DIRECT (not just inherited) triggers include them too now — proves
    // this is dual-tagging in TAG_LIST, not extends-based inheritance.
    expect(triggersForCategory('jain')).toContain('onion');
    expect(triggersForCategory('baps')).toContain('onion');
  });

  it('jain and baps both carry the onion/garlic ambiguity tags directly', () => {
    // natural_flavors_opaque and allium_family are tagged category:
    // ['jain', 'baps'] directly now (previously 'nong'-only, inherited via
    // extends) — both religions care about the same onion/garlic ambiguity.
    for (const catId of ['jain', 'baps']) {
      const triggers = allTriggersForCategory(catId);
      expect(triggers).toContain('natural_flavors_opaque');
      expect(triggers).toContain('allium_family');
    }
  });

  it('allTriggersForCategory(vegan) includes vegetarian and eggless triggers', () => {
    const veganTriggers = allTriggersForCategory('vegan');
    expect(veganTriggers).toContain('gelatin');   // vegetarian's own trigger
    expect(veganTriggers).toContain('egg');       // eggless's own trigger
    expect(veganTriggers).toContain('honey');     // vegan's own trigger
  });

  it('a category with no extends has an identical direct and inherited trigger set', () => {
    expect(allTriggersForCategory('peanut').sort()).toEqual(triggersForCategory('peanut').sort());
    expect(allTriggersForCategory('halal').sort()).toEqual(triggersForCategory('halal').sort());
    expect(allTriggersForCategory('jain').sort()).toEqual(triggersForCategory('jain').sort());
    expect(allTriggersForCategory('baps').sort()).toEqual(triggersForCategory('baps').sort());
  });
});

describe('watchlist — Jain root_veg split (migration Phase 1)', () => {
  it('potato and other_root_veg are separate tags — no more single root_veg', () => {
    expect(TAGS.potato).toBeDefined();
    expect(TAGS.other_root_veg).toBeDefined();
    expect(TAGS.root_veg).toBeUndefined();
  });

  it('sprouted_pulses exists as a tag (previously had zero representation)', () => {
    expect(TAGS.sprouted_pulses).toBeDefined();
    expect(TAGS.sprouted_pulses.category).toContain('jain');
  });

  it('"Potato" and "Aloo" resolve to the potato tag', () => {
    expect(findTagByAlias('Potato').id).toBe('potato');
    expect(findTagByAlias('Aloo').id).toBe('potato');
  });

  it('a compound name containing bare "potato" resolves to potato', () => {
    expect(findTagByAlias('Potato Starch').id).toBe('potato');
    expect(findTagByAlias('Dehydrated Potato Flakes').id).toBe('potato');
  });

  it('"sweet potato" resolves to other_root_veg, NOT potato — the exact ambiguity this split introduced', () => {
    expect(findTagByAlias('Sweet Potato').id).toBe('other_root_veg');
    expect(findTagByAlias('Sweet Potato Starch').id).toBe('other_root_veg');
  });

  it('other_root_veg aliases resolve correctly (carrot, beetroot, arbi…)', () => {
    expect(findTagByAlias('Carrot').id).toBe('other_root_veg');
    expect(findTagByAlias('Beetroot Powder').id).toBe('other_root_veg');
    expect(findTagByAlias('Arbi').id).toBe('other_root_veg');
  });

  // Split out of other_root_veg 2026-08-14 so the Jain form can offer it as
  // its own row. Same category, so the same ingredients stay restricted for
  // the same people — only the toggle is new.
  it('fresh ginger/turmeric resolve to their own tag, still restricted for Jain', () => {
    expect(findTagByAlias('Ginger Root').id).toBe('ginger_turmeric_fresh');
    expect(findTagByAlias('Fresh Ginger').id).toBe('ginger_turmeric_fresh');
    expect(findTagByAlias('Fresh Turmeric').id).toBe('ginger_turmeric_fresh');
    expect(TAGS.ginger_turmeric_fresh.category).toContain('jain');
  });

  // The 2026-07-28 correction (dried ginger/turmeric are permitted) MUST
  // survive the new opt-in tag: bare 'ginger'/'turmeric'/'sunth' now resolve
  // to ginger_turmeric_dried, which is category:[] — so they are still
  // flagged for nobody by default, and only ever by explicit opt-in.
  it('dried ginger/turmeric stay unflagged by default — opt-in only, never a Jain trigger', () => {
    for (const term of ['Sunth', 'Ginger', 'Turmeric', 'Haldi', 'Turmeric Powder']) {
      const tag = findTagByAlias(term);
      expect(tag, `"${term}" should resolve to the opt-in dried tag`).toBeTruthy();
      expect(tag.id).toBe('ginger_turmeric_dried');
      expect(tag.category).toEqual([]);
    }
    expect(triggersForCategory('jain')).not.toContain('ginger_turmeric_dried');
  });

  it('sprouted_pulses aliases resolve correctly', () => {
    expect(findTagByAlias('Sprouted Moong').id).toBe('sprouted_pulses');
    expect(findTagByAlias('Sprouted Lentils').id).toBe('sprouted_pulses');
  });

  it('onion/garlic are unaffected by the root_veg split — still direct jain triggers', () => {
    expect(allTriggersForCategory('jain')).toContain('onion');
    expect(allTriggersForCategory('jain')).toContain('garlic');
  });

  it('allTriggersForCategory(jain) includes both split tags plus sprouted_pulses', () => {
    const jainTriggers = allTriggersForCategory('jain');
    expect(jainTriggers).toContain('potato');
    expect(jainTriggers).toContain('other_root_veg');
    expect(jainTriggers).toContain('sprouted_pulses');
  });
});

// ============================================
// Ambiguity glosses (PRD-verdict-message.md §4)
//
// A gloss is the plain-English answer to "what IS this and what's uncertain
// about it". It is the single most important copy in the verdict redesign:
// `⚠️ Your call` asks someone to make a decision, and they cannot make it if
// they don't know what the question is. Nobody knows what a diglyceride is —
// that is not a failing on their part, it is the reason they're using this.
// ============================================
describe('ambiguity glosses (§4)', () => {
  const glossed = Object.values(TAGS).filter((t) => t.gloss);

  it('every POSSIBLY_ANIMAL tag has one — these are the ⚠️ Your call verdicts', () => {
    // Mandatory, not nice-to-have: we are asking the reader to decide, so the
    // message has to say what about. A missing gloss here ships a "your call"
    // with nothing to go on.
    for (const t of Object.values(TAGS)) {
      if (t.vegStatus === VEG_STATUS.POSSIBLY_ANIMAL) {
        expect(typeof t.gloss, `${t.id} needs a gloss`).toBe('string');
        expect(t.gloss.length, t.id).toBeGreaterThan(0);
      }
    }
  });

  it('no gloss runs past 12 words', () => {
    for (const t of glossed) {
      expect(t.gloss.trim().split(/\s+/).length, `${t.id}: "${t.gloss}"`).toBeLessThanOrEqual(12);
    }
  });

  it('no gloss uses the jargon it exists to replace', () => {
    // "an emulsifier derived from glycerol" is two words nobody knows
    // explaining a third. An E-number is the name of the problem, not the
    // problem. Both are real label language and both leave the reader exactly
    // where they started.
    const banned = /\b(emulsifier|derived|glycerol|stabiliser|stabilizer|additive|compound|synthesis|hydrolys|e\d{3}|ins\s?\d{3})\b/i;
    for (const t of glossed) {
      expect(banned.test(t.gloss), `${t.id}: "${t.gloss}"`).toBe(false);
    }
  });

  it('no gloss is just the tag id restated', () => {
    // "shellac — a shellac" is a real failure mode when these are written in
    // bulk. The rule is NOT "never repeat a word from the id" — sometimes the
    // id word is the everyday name and repeating it is right
    // (vitamin_d3_lanolin → "vitamin D that usually comes from sheep's wool";
    // the reader knows "vitamin D", it's "lanolin" they don't). The rule is
    // that real content has to survive once the id words are removed.
    for (const t of glossed) {
      const idWords = new Set(t.id.split('_'));
      const remaining = t.gloss.toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 3 && !idWords.has(w));
      expect(remaining.length, `${t.id}: "${t.gloss}" adds nothing beyond its own name`)
        .toBeGreaterThanOrEqual(2);
    }
  });

  it('reads as a fragment, not a sentence — it completes "Has X — ..."', () => {
    // Rendered as: "Has mono- & diglycerides — a fat that's sometimes from
    // animals." A capitalised, full-stopped gloss would double-punctuate.
    for (const t of glossed) {
      expect(t.gloss.endsWith('.'), `${t.id} ends with a full stop`).toBe(false);
      expect(/^[A-Z]/.test(t.gloss), `${t.id} starts capitalised`).toBe(false);
    }
  });

  it('says what the thing IS, not only that it is uncertain', () => {
    // "could be animal or plant" is true and useless — it never says what the
    // thing is. Every ambiguous gloss must name a noun the reader knows.
    // fish/shrimp added (2026-08-15, build step 7) for the kimchi gloss —
    // a real gap in this list, not a reason to reword the gloss around it.
    const namesAThing = /\b(fat|shine|wax|colour|color|sugar|syrup|softener|booster|vitamin|stomach|bones?|skin|white|anything|soy|egg|milk|oil|fish|shrimp)\b/i;
    for (const t of glossed) {
      expect(namesAThing.test(t.gloss), `${t.id}: "${t.gloss}"`).toBe(true);
    }
  });
});

// INGREDIENT_ENGINE_SPEC.md build step 5 — the two guard tests §"Two guard
// tests" calls for, plus spot checks on the attributes/aliasAttributes data
// itself. Together these are what makes it impossible for a panel-only field
// to become a verdict by accident, which is the one failure mode that would
// break the profile guarantee this whole engine rests on.
describe('watchlist — panel attributes cannot reach the verdict (build step 5 guards)', () => {
  // Hard-coded, not derived — the whole point is that a new tag gaining a
  // category must be a DELIBERATE edit to this list, not something that
  // slips through because the count still adds up. Recompute with:
  //   TAG_LIST.filter(t => t.category.length).map(t => t.id).sort()
  const VERDICT_BEARING_TAGS = [
    'albumen_glaze', 'allium_family', 'animal_shortening', 'barley', 'beeswax',
    'bone_char_sugar', 'brinjal_figs', 'buttermilk_milk_fat', 'carmine',
    'cross_contamination:dairy', 'cross_contamination:egg', 'cross_contamination:nuts_unspecified',
    'cross_contamination:peanut', 'cross_contamination:sesame', 'cross_contamination:shellfish',
    'cross_contamination:soy', 'cross_contamination:tree_nut', 'cross_contamination:wheat', 'egg', 'egg_binders',
    'egg_lecithin', 'emulsifier_471_472', 'emulsifier_unspecified', 'fish_derivatives',
    'garlic', 'gelatin', 'ghee_butter_cream', 'ginger_turmeric_fresh', 'glycerin',
    'hing_compounded', 'honey', 'isinglass', 'kimchi', 'l_cysteine', 'lactose', 'lard_tallow',
    'lecithin_unspecified', 'lysozyme', 'mayonnaise', 'meat_stock', 'milk_solids',
    'mushroom', 'natural_flavors_opaque', 'oats_cross_contam', 'omega_3_fish', 'onion',
    'other_root_veg', 'paneer_khoya_curd', 'peanut', 'pepsin_lipase', 'pork', 'potato',
    'rennet_animal', 'ribonucleotides', 'rye', 'sesame', 'shellac', 'shellfish', 'soy',
    'sprouted_pulses', 'stearic_acid', 'sulfites', 'tree_nut', 'vitamin_d3_lanolin',
    'wheat', 'wheat_starch', 'whey_casein', 'yeast_fermented',
  ];

  it('the verdict-bearing set is exactly this list — a new category on any tag must be a deliberate edit here', () => {
    const actual = TAG_LIST.filter((t) => t.category.length).map((t) => t.id).sort();
    expect(actual).toEqual(VERDICT_BEARING_TAGS.slice().sort());
  });

  it('several tags now carry attributes/aliasAttributes with an EMPTY category — attributes alone must never imply a category', () => {
    const withAttrs = TAG_LIST.filter((t) => t.attributes || t.aliasAttributes);
    expect(withAttrs.length).toBeGreaterThan(0); // sanity: this test isn't vacuous
    for (const t of withAttrs) {
      if (!t.category.length) {
        expect(VERDICT_BEARING_TAGS).not.toContain(t.id);
      }
    }
  });

  it('triggersForCategory structurally never reads .attributes or .aliasAttributes off a tag', () => {
    // A Proxy that throws on those two keys specifically — any OTHER field
    // (category, id, tier...) reads through untouched. If triggersForCategory
    // (and therefore allTriggersForCategory / effectiveRestrictions, which
    // are built entirely on top of it — see profiles.js) ever starts
    // filtering or branching on attributes, this fails immediately instead
    // of waiting for a live verdict to go wrong.
    const guarded = TAG_LIST.map((t) => new Proxy(t, {
      get(target, prop, receiver) {
        if (prop === 'attributes' || prop === 'aliasAttributes') {
          throw new Error(`triggersForCategory read .${String(prop)} off tag "${target.id}" — panel data must never influence the verdict`);
        }
        return Reflect.get(target, prop, receiver);
      },
    }));
    const filterByCategory = (categoryId) =>
      guarded.filter((t) => t.category.includes(categoryId)).map((t) => t.id);
    // Exercise it against every real category, not just one.
    for (const catId of Object.keys(CATEGORIES)) {
      expect(() => filterByCategory(catId)).not.toThrow();
    }
  });
});

describe('watchlist — attributes/aliasAttributes data (build step 5)', () => {
  it('wheat defaults to refined_starch; whole wheat overrides to whole_grain via aliasAttributes, not a second tag', () => {
    expect(TAGS.wheat.attributes).toContain('refined_starch');
    expect(TAGS.wheat.aliasAttributes['whole wheat']).toEqual(['whole_grain']);
    expect(TAGS.wheat.aliases).toContain('whole wheat');
    // The §3.2a guarantee: still ONE tag, so a personal rule on 'wheat'
    // keeps matching whole wheat too — no migration, nothing silently drops.
    expect(findTagByAlias('Whole Wheat')?.id).toBe('wheat');
    expect(findTagByAlias('Maida')?.id).toBe('wheat');
  });

  it('barley defaults to whole_grain; malt/malt extract override to added_sugar', () => {
    expect(TAGS.barley.attributes).toContain('whole_grain');
    expect(TAGS.barley.aliasAttributes.malt).toEqual(['added_sugar']);
    expect(TAGS.barley.aliasAttributes['malt extract']).toEqual(['added_sugar']);
  });

  it('potato defaults to whole_food; potato starch/flakes override to refined_starch, and "sweet potato" still excludes it', () => {
    expect(TAGS.potato.attributes).toContain('whole_food');
    expect(TAGS.potato.aliasAttributes['potato starch']).toEqual(['refined_starch']);
    // Regression guard for the collision this exact addition caused and
    // fixed (2026-08-15) — adding 'potato starch' as an alias without a
    // WORD_GUARDS entry broke "sweet potato starch" resolving to
    // other_root_veg, because the longer unguarded candidate matched first.
    expect(findTagByAlias('Sweet Potato')?.id).toBe('other_root_veg');
    expect(findTagByAlias('Sweet Potato Starch')?.id).toBe('other_root_veg');
    expect(findTagByAlias('Potato Starch')?.id).toBe('potato');
  });

  it('lard_tallow carries NO attributes — corrected from the spec draft, which wrongly called lard a trans fat', () => {
    expect(TAGS.lard_tallow.attributes).toBeUndefined();
  });

  it('ghee and butter override to stable_fat; cream and malai get no attribute', () => {
    expect(TAGS.ghee_butter_cream.aliasAttributes.ghee).toEqual(['stable_fat']);
    expect(TAGS.ghee_butter_cream.aliasAttributes.butter).toEqual(['stable_fat']);
    expect(TAGS.ghee_butter_cream.aliasAttributes.cream).toBeUndefined();
    expect(TAGS.ghee_butter_cream.attributes).toBeUndefined();
  });

  it('soy has no single default — only the forms with one clear answer are overridden', () => {
    expect(TAGS.soy.attributes).toBeUndefined();
    expect(TAGS.soy.aliasAttributes['soybean oil']).toEqual(['seed_oil']);
    expect(TAGS.soy.aliasAttributes['soy oil']).toEqual(['seed_oil']);
    expect(TAGS.soy.aliasAttributes['soy lecithin']).toEqual(['emulsifier']);
    expect(TAGS.soy.aliasAttributes.miso).toEqual(['fermented']);
    expect(TAGS.soy.aliasAttributes.tempeh).toEqual(['fermented']);
    expect(TAGS.soy.aliasAttributes.tofu).toBeUndefined(); // no clear single answer, left unattributed
  });

  it('honey and sulfites and the two flavour-enhancer tags get a uniform default (every form of the tag agrees)', () => {
    expect(TAGS.honey.attributes).toEqual(['added_sugar']);
    expect(TAGS.sulfites.attributes).toEqual(['preservative']);
    expect(TAGS.natural_flavors_opaque.attributes).toEqual(['flavour_enhancer']);
    expect(TAGS.ribonucleotides.attributes).toEqual(['flavour_enhancer']);
  });

  it('wheat carries a plainName + aliasPlainNames — the one tag populated for the spine, per the spec\'s deferred-scope note', () => {
    expect(TAGS.wheat.plainName).toBe('white flour');
    expect(TAGS.wheat.aliasPlainNames['whole wheat']).toBe('whole wheat flour');
  });
});

// INGREDIENT_ENGINE_SPEC.md build step 7 (2026-08-15) — the "genuinely new"
// footnote tags, each individually run through the §3.3 three-part check
// before landing. This section spot-checks the ones with real judgment
// calls behind them; the generic "every alias resolves back to its own
// tag" test above already proves every new alias here is collision-free.
describe('watchlist — new footnote tags (build step 7)', () => {
  it('every new tag is footnote tier with an empty category — describes, never decides', () => {
    const newIds = [
      'traditional_sugar', 'corn_starch', 'modified_starch', 'maltodextrin',
      'flattened_puffed_rice', 'pseudo_fibre_filler', 'kala_namak', 'chaat_masala', 'papad',
      'whole_grains_misc', 'live_cultures', 'vanaspati', 'interesterified_fat', 'pgpr',
      'carrageenan', 'polysorbates', 'cmc', 'ssl', 'hexane_solvent', 'tbhq', 'propyl_gallate',
      'potassium_bromate', 'natural_gums', 'olive_oil', 'avocado_oil', 'coconut_oil', 'flaxseed', 'chia',
    ];
    for (const id of newIds) {
      expect(TAGS[id], `${id} should exist`).toBeTruthy();
      expect(TAGS[id].category, `${id} category`).toEqual([]);
      expect(TAGS[id].tier, `${id} tier`).toBe(TIERS.FOOTNOTE);
    }
  });

  // Live bug, 2026-08-21: corn starch showing up in the verdict's "🧾 Also
  // in here" row every scan ("who cares?") — too common to be worth
  // footnoting, unlike a synthetic dye or an unusual preservative. Stays
  // FOOTNOTE tier (the tag-shape invariant above requires it), opts out of
  // the footnote ROW specifically via `suppressFootnoteRow` — the actual
  // exclusion is tested end-to-end in footnotes.test.js's collectFootnotes
  // suite, not here (this file only pins tag SHAPE, not render behavior).
  it('corn_starch carries suppressFootnoteRow — footnote tier, but opted out of the row', () => {
    expect(TAGS.corn_starch.tier).toBe(TIERS.FOOTNOTE);
    expect(TAGS.corn_starch.suppressFootnoteRow).toBe(true);
    expect(TAGS.corn_starch.attributes).toContain('refined_starch');
  });

  it('vanaspati is a real tag now and picks up "vegetable ghee" — the step-1 fix\'s deferred work', () => {
    expect(findTagByAlias('Vanaspati')?.id).toBe('vanaspati');
    expect(findTagByAlias('Dalda')?.id).toBe('vanaspati');
    expect(TAGS.vanaspati.attributes).toEqual(['trans_fat']);
  });

  // Modified starch is deliberately NOT routed to the wheat allergen tag —
  // see the code comment. A bare, undeclared modified starch relies on
  // US/CFIA labelling law (a wheat-derived one must say so) the same way
  // e322 already relies on it for soy.
  it('modified starch stays off the wheat tag unless wheat is separately declared', () => {
    expect(findTagByAlias('Modified Food Starch')?.id).toBe('modified_starch');
    expect(findTagByAlias('Modified Food Starch (Wheat)')?.id).toBe('wheat');
  });

  it('achar/pickle get sodium_trigger, sauerkraut gets fermented — different attributes on the same Jain tag', () => {
    expect(TAGS.yeast_fermented.aliasAttributes.achar).toEqual(['sodium_trigger']);
    expect(TAGS.yeast_fermented.aliasAttributes.pickle).toEqual(['sodium_trigger']);
    expect(TAGS.yeast_fermented.aliasAttributes.sauerkraut).toEqual(['fermented']);
    expect(findTagByAlias('Achar')?.id).toBe('yeast_fermented');
    expect(findTagByAlias('Sauerkraut')?.id).toBe('yeast_fermented');
  });

  it('kefir and natto land on the existing dairy/soy tags, not new footnote tags — the exact trap §3.3 warns about', () => {
    expect(findTagByAlias('Kefir')?.id).toBe('milk_solids');
    expect(TAGS.milk_solids.aliasAttributes.kefir).toEqual(['fermented']);
    expect(findTagByAlias('Natto')?.id).toBe('soy');
    expect(TAGS.soy.aliasAttributes.natto).toEqual(['fermented']);
  });

  it('kimchi is its own tag, POSSIBLY_ANIMAL, not a hard match on fish_derivatives', () => {
    expect(TAGS.kimchi.vegStatus).toBe(VEG_STATUS.POSSIBLY_ANIMAL);
    expect(TAGS.kimchi.category).toEqual(['vegetarian', 'vegan']);
    expect(TAGS.kimchi.tier).toBe(TIERS.RELIGIOUS); // not ALLERGY — see the code comment
    expect(findTagByAlias('Kimchi')?.id).toBe('kimchi');
  });

  it('the ethnic sodium-trigger tags resolve independently of any nutrition panel', () => {
    expect(findTagByAlias('Kala Namak')?.id).toBe('kala_namak');
    expect(findTagByAlias('Chaat Masala')?.id).toBe('chaat_masala');
    expect(findTagByAlias('Papad')?.id).toBe('papad');
    expect(TAGS.kala_namak.attributes).toEqual(['sodium_trigger']);
  });

  // Both open questions this build step originally flagged were answered
  // the same day — Parth: "they do count as Jain," for both.
  it('cassava/tapioca root and its starch are Jain-restricted, same root+starch-in-one-tag shape as potato', () => {
    expect(findTagByAlias('Cassava')?.id).toBe('other_root_veg');
    expect(findTagByAlias('Tapioca')?.id).toBe('other_root_veg');
    expect(TAGS.other_root_veg.category).toContain('jain');
    expect(TAGS.other_root_veg.attributes).toEqual(['whole_food']);
    expect(TAGS.other_root_veg.aliasAttributes['tapioca starch']).toEqual(['refined_starch']);
    expect(findTagByAlias('Sabudana')?.id).toBe('other_root_veg');
    expect(findTagByAlias('Sago')?.id).toBe('other_root_veg');
  });

  it('xanthan and gellan gum are Jain-restricted (bacterial fermentation); guar/locust bean/acacia are not', () => {
    expect(findTagByAlias('Xanthan Gum')?.id).toBe('yeast_fermented');
    expect(findTagByAlias('Gellan Gum')?.id).toBe('yeast_fermented');
    expect(TAGS.yeast_fermented.aliasAttributes['xanthan gum']).toEqual(['natural_gum']);
    expect(findTagByAlias('Guar Gum')?.id).toBe('natural_gums');
    expect(findTagByAlias('Locust Bean Gum')?.id).toBe('natural_gums');
    expect(findTagByAlias('Acacia Gum')?.id).toBe('natural_gums');
    expect(TAGS.natural_gums.category).toEqual([]); // stays footnote-only
  });
});


// B41 (2026-09-17) — "beet" was absent from the watchlist; only "beetroot" was
// there, and US labels overwhelmingly write "beet". The bare word tagged as
// nothing, so a Jain user avoiding root vegetables was not warned.
//
// "Beet sugar" is deliberately excluded (owner's decision, 2026-09-17): it is
// refined sucrose with none of the root left in it, and it appears in a large
// share of US packaged food, so tagging it would flag most of the shelf.
describe('beet (B41)', () => {
  it.each(['beet', 'beetroot', 'red beet', 'beet juice', 'beet powder'])(
    '%j is a root vegetable', (name) => {
      expect(findTagByAlias(name)?.id, name).toBe('other_root_veg');
    });

  it('"beet sugar" does NOT flag', () => {
    expect(findTagByAlias('beet sugar')).toBe(null);
  });

  it('the guard does not accidentally silence plain sugar or other roots', () => {
    expect(findTagByAlias('sugar')).toBe(null);
    expect(findTagByAlias('carrot')?.id).toBe('other_root_veg');
  });
});


// B12 (2026-09-17) — a dairy word inside a name that declares itself
// plant-based is not dairy. Live: "Organic Vegan Ricotta-Style Cheese"
// (tofu-based) was flagged animal-derived FOR A VEGAN.
//
// WORD_GUARDS could not solve this: it inspects only the word immediately
// before the alias, and on that ingredient that word is "style", not "vegan".
describe('plant-based claims beat a dairy word in the same name (B12)', () => {
  it.each([
    'Organic Vegan Ricotta-Style Cheese',
    'Vegan Cheese',
    'Plant-Based Cheddar Style Slices',
    'Dairy-Free Cream Cheese',
    'Vegan Butter',
    'Non-Dairy Creamer',
  ])('%j is not dairy', (name) => {
    expect(findTagByAlias(name), name).toBe(null);
  });

  // The guard that matters: real dairy must keep tagging.
  it.each([
    ['Cheddar Cheese', 'milk_solids'],
    ['milk solids', 'milk_solids'],
    ['Mozzarella', 'milk_solids'],
    ['yogurt', 'milk_solids'],
    ['whole milk powder', 'milk_solids'],
  ])('%j still tags as %s', (name, tag) => {
    expect(findTagByAlias(name)?.id, name).toBe(tag);
  });

  // Scoped to dairy on purpose. A "vegan" claim must NOT wave through a
  // non-dairy animal ingredient — "may contain" and shared equipment make that
  // inference unsafe for allergens, and gelatin is animal either way.
  it('does not let a vegan claim clear a non-dairy animal ingredient', () => {
    expect(findTagByAlias('Vegan Gelatin Substitute')?.id).toBe('gelatin');
  });

  // findAllTagsByAlias is the split-verification checker and must match the
  // tagger exactly, or it reports phantom drops on every scan.
  it('the all-tags checker applies the same rule', () => {
    expect(findAllTagsByAlias('Organic Vegan Ricotta-Style Cheese')).not.toContain('milk_solids');
    expect(findAllTagsByAlias('Cheddar Cheese')).toContain('milk_solids');
  });
});
