// ============================================
// contains-statement-live-verification.test.js — INGREDIENT_ENGINE_SPEC.md
// build step 8a, "Before shipping, verify against live OFF records".
//
// These are `it.todo`, and unlike every other it.todo in this codebase
// (see benchmark.test.js), they will NEVER become ordinary `it()` unit
// tests — the whole point is that they need REAL, LIVE OpenFoodFacts data,
// which vitest has no access to. This file exists so `npm test`'s summary
// output keeps surfacing this as outstanding work until someone actually
// does it (deploy to staging, `npx wrangler tail --env staging`, message a
// handful of real barcoded products through the bot) and comes back to
// either promote the finding into a real test elsewhere or delete/update
// this checklist to reflect what was learned.
//
// Do NOT write a fake assertion here to turn one green early — same rule
// benchmark.test.js's own header states for its PANEL section.
// ============================================
import { describe, it } from 'vitest';

describe('build step 8a — live verification owed before this reaches prod', () => {
  it.todo('how often a real OFF ingredients_text value actually contains a parseable "Contains:" substring, vs. FSSAI-style/absent/folded into allergens_tags instead — pull a sample of real records and count');
  it.todo('the comma-split logic in parseContainsStatement holds against real printed formatting, not just tests/contains-statement.test.js\'s hand-written fixtures');
  it.todo('allergens_tags is actually populated on a meaningful share of real records with ingredients_text (tagsFromAllergensTags is a no-op on every record where it is empty)');
  it.todo('a real record where allergens_tags and the regex DISAGREE — confirm which one was right, and whether the "prefer allergens_tags" precedence in rebuild-food.js is actually the safer call in practice');
  it.todo('the vision-path contains_statement_text field: does Claude actually populate it reliably on a real photographed CONTAINS line, and does it ever bleed in "may contain" text despite the schema instruction not to?');
});
