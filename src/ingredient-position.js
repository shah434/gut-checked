// ============================================
// ingredient-position.js — INGREDIENT_ENGINE_SPEC.md build step 6:
// position (§2.4) and compound-ingredient parsing (§2.3), for the PANEL
// only. Nothing reads this yet.
//
// Deliberately SEPARATE from ingredient-split.js and changes nothing about
// its behaviour or output shape. That file's splitter keeps a compound
// item like "Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy
// Lecithin)" as ONE string, on purpose — decomposing it would turn one
// safety violation into four and change both `violations` and `deciding`
// (evaluateVerdict). The safety path must not change, and does not: this
// module only ever CONSUMES splitIngredientText's existing `ingredients`
// output, never replaces or alters what retagAgainstWatchlist sees.
//
// The panel wants the opposite of the safety path: it needs to know a
// compound item's own name ("Chocolate Chips") AND that sugar is hiding
// inside it, at the PARENT's position, not a new one of its own — that's
// how "sugar in the top 3" gets caught even when sugar never appears as
// its own bracket-free item (INGREDIENT_ENGINE_SPEC.md §2.3).
// ============================================
import { scanSplit, cleanItem } from './ingredient-split.js';

export const POSITION_BUCKET = { PRIMARY: 'PRIMARY', SECONDARY: 'SECONDARY', MINOR: 'MINOR' };

// One shared definition (§2.4) — no rule may define its own "top 3".
export function bucketFor(position) {
  if (position <= 3) return POSITION_BUCKET.PRIMARY;
  if (position <= 7) return POSITION_BUCKET.SECONDARY;
  return POSITION_BUCKET.MINOR;
}

// Depth-aware: pull every TOP-LEVEL bracket group out of `s`, plus the
// "head" text with those groups removed. A group's OWN contents may still
// contain further-nested brackets ("Cocoa Butter (Fair Trade)") — those
// are left intact inside that sub-item's name, never recursed into. Same
// one-level-only philosophy ingredient-split.js already uses at the top
// level: depth 0 is where boundaries are decided, anything deeper is
// atomic.
function extractBracketGroups(s) {
  let head = '';
  const groups = [];
  let depth = 0;
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('([{'.includes(ch)) {
      if (depth === 0) buf = '';
      else buf += ch;
      depth++;
      continue;
    }
    if (')]}'.includes(ch)) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) { groups.push(buf); buf = ''; }
      else buf += ch;
      continue;
    }
    if (depth === 0) head += ch;
    else buf += ch;
  }
  return { head: cleanItem(head), groups };
}

// A top-level item's own bracket group(s), split into individual
// sub-ingredient names — reusing scanSplit so "Vitamin A (1,000 IU),
// Vitamin D" inside a group splits exactly as correctly as it would at
// the top level, and "Mono-, Diglycerides" inside a group isn't torn on
// the hyphen-comma either.
function subNamesOf(name) {
  const { groups } = extractBracketGroups(name);
  const names = [];
  for (const g of groups) {
    for (const piece of scanSplit(g).items) {
      const cleaned = cleanItem(piece);
      if (cleaned) names.push(cleaned);
    }
  }
  return names;
}

// items: [{name}], the exact shape splitIngredientText's `ingredients`
// field already produces (and retagAgainstWatchlist already consumes) —
// this is the intended integration point, run alongside that call, never
// instead of it.
//
// Returns one entry per TOP-LEVEL item, each carrying its own 1-based
// position/bucket, plus a `subIngredients` array for anything found
// inside its own bracket group(s) — each sub-ingredient inheriting the
// PARENT's position/bucket, per §2.3's "the sugar above is position 1,
// not position 2".
export function positionIngredients(items) {
  return (items || []).map((item, i) => {
    const position = i + 1;
    const bucket = bucketFor(position);
    const { head } = extractBracketGroups(item.name);
    const subIngredients = subNamesOf(item.name).map((name) => ({ name, position, bucket }));
    return { name: item.name, head, position, bucket, subIngredients };
  });
}

// Top-level count is what's shown as "the" ingredient count (§2.3) — sub-
// ingredients are never added into it, only reported separately.
export function ingredientCounts(positioned) {
  const topLevel = (positioned || []).length;
  const subIngredients = (positioned || []).reduce((sum, p) => sum + p.subIngredients.length, 0);
  return { topLevel, subIngredients };
}

// "23 ingredients, plus 10+ inside them" (§2.3's own worked example) —
// rounded DOWN to the nearest 5, never an exact number. Sub-ingredient
// counting across nested groups is meant to be informative, not precise;
// an exact "plus 7 inside them" implies a rigor the parsing doesn't have
// (a further-nested bracket is deliberately left unrecursed, per
// extractBracketGroups above, so the true count can run higher than what
// gets counted here).
export function ingredientCountLine(counts) {
  const c = counts || { topLevel: 0, subIngredients: 0 };
  if (!c.subIngredients) return `${c.topLevel} ingredients`;
  if (c.subIngredients < 5) return `${c.topLevel} ingredients, plus a few inside them`;
  const rounded = Math.floor(c.subIngredients / 5) * 5;
  return `${c.topLevel} ingredients, plus ${rounded}+ inside them`;
}
