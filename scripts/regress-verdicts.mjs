// ============================================
// scripts/regress-verdicts.mjs — the verdicts that must never move (12, plus
// one warn-only case added 2026-09-24).
//
// Written 2026-09-17, after a batch of 31 bug fixes touched tagging, the
// watchlist, the cache key and the verdict renderer. Unit tests cover each fix
// in isolation; this covers the thing they cannot — that an ORDINARY scan still
// answers the way it did before any of them landed.
//
// Every case here was observed live BEFORE the fixes, so a change is a
// REGRESSION, not a finding. Six are plain diet checks that have nothing to do
// with the fixes and are the real point of the file; the other six are the
// fixed behaviours themselves, kept so they cannot quietly revert.
//
//   node scripts/regress-verdicts.mjs        # sends the scans
//   (read the replies with scripts/read-replies.mjs against a tail capture)
//
// Phones are derived from the clock, so each run gets its own block and never
// inherits a previous run's profile — the same reason corpus-run.mjs does it.
// ============================================
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const BASE = 19996100000 + (Math.floor(Date.now() / 60000) % 80000);
const D = process.env.D;

const CASES = [
  { id: '6.x veg gelatin',    setup: ['I am vegetarian'], msg: 'Ingredients: water, gelatin, sugar',            want: '❌' },
  { id: '6.x veg clean',      setup: ['I am vegetarian'], msg: 'Ingredients: water, sugar, salt',               want: '✅' },
  { id: 'jain onion',         setup: ['I am Jain'],       msg: 'Ingredients: water, onion, salt',               want: '❌' },
  { id: 'jain clean',         setup: ['I am Jain'],       msg: 'Ingredients: water, rice, salt',                want: '✅' },
  { id: 'vegan milk',         setup: ["I'm vegan"],       msg: 'Ingredients: water, milk solids, sugar',        want: '❌' },
  { id: 'peanut advisory',    setup: ['I am vegetarian','I am allergic to peanuts'], msg: 'Ingredients: wheat flour, sugar. May contain peanuts.', want: '❌' },
  { id: 'unrelated allergy',  setup: ['I am vegetarian','I am allergic to peanuts'], msg: 'Ingredients: wheat flour, sugar. May contain soy.',     want: '✅' },
  // Added 2026-09-24 (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md): the SAME label
  // as 'peanut advisory' above, for a user who answered the may-contain
  // question with "Just warn me". ✅ with a ⚠️ Heads up line; the case above
  // (question left unanswered) must stay ❌.
  { id: 'peanut warn-only',   setup: ['I am vegetarian','I am allergic to peanuts','Just warn me'], msg: 'Ingredients: wheat flour, sugar. May contain peanuts.', want: '✅' },
  { id: 'B24 bracket',        setup: ['I am Jain'],       msg: 'Ingredients: Water, Salt, Vegetable Extracts (spinach, beet, shiitake mushroom), Sugar', want: '❌' },
  { id: 'B12 vegan cheese',   setup: ["I'm vegan"],       msg: 'Ingredients: Water, Organic Vegan Ricotta-Style Cheese, Basil', want: '✅' },
  { id: 'B12 real cheese',    setup: ["I'm vegan"],       msg: 'Ingredients: Water, Cheddar Cheese, Basil',     want: '❌' },
  { id: 'B41 beet',           setup: ['I am Jain'],       msg: 'Ingredients: water, beet, salt',                want: '❌' },
  { id: 'B41 beet sugar',     setup: ['I am Jain'],       msg: 'Ingredients: water, beet sugar, salt',          want: '✅' },
];

let n = 0;
for (const c of CASES) {
  const phone = String(BASE + (n++) * 7);
  c.phone = phone;
  for (const m of c.setup) { await run('node', ['scripts/send-msg.mjs', phone, m]); await new Promise(r => setTimeout(r, 1200)); }
  await new Promise(r => setTimeout(r, 1500));
  await run('node', ['scripts/send-msg.mjs', phone, c.msg]);
  await new Promise(r => setTimeout(r, 2500));
}
console.log(JSON.stringify(CASES.map(c => ({ id: c.id, phone: c.phone, want: c.want })), null, 0));
