// ============================================
// tradition-ask.test.js — resurfacing Jain / Swaminarayan (2026-07-28).
//
// Replaces an ask that fired after ONE onion/garlic hit and guessed a single
// tradition outright. These pin the two design rules that replaced it: never
// guess which tradition, and treat the label as a volume control rather than
// as evidence about the person.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  scanSuggestsTradition, flagSuggestsTradition, traditionAskEligible,
  buildTraditionAsk, buildTraditionWhichAsk, resolveTraditionPick, traditionExtras,
  TRADITION_JAIN, TRADITION_BAPS, TRADITION_NEITHER, TRADITION_YES, TRADITION_DECLINED_TEXT,
} from '../src/tradition-ask.js';

const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });
const ALLIUMS = [ing('onion powder', 'onion'), ing('garlic powder', 'garlic')];

describe('scanSuggestsTradition — the label trigger', () => {
  it('needs BOTH alliums, not either', () => {
    expect(scanSuggestsTradition([ing('onion', 'onion'), ing('potato', 'potato')])).toBe(false);
    expect(scanSuggestsTradition([ing('garlic', 'garlic'), ing('potato', 'potato')])).toBe(false);
    expect(scanSuggestsTradition([...ALLIUMS, ing('potato', 'potato')])).toBe(true);
  });

  it('needs a root-ish or rare marker alongside them', () => {
    // Alliums alone appear on too much of the shelf to interrupt for.
    expect(scanSuggestsTradition(ALLIUMS)).toBe(false);
    expect(scanSuggestsTradition([...ALLIUMS, ing('carrot', 'other_root_veg')])).toBe(true);
    for (const [n, t] of [['mushroom', 'mushroom'], ['honey', 'honey'],
                          ['sprouts', 'sprouted_pulses'], ['figs', 'brinjal_figs']]) {
      expect(scanSuggestsTradition([...ALLIUMS, ing(n, t)]), t).toBe(true);
    }
  });

  it('counts ginger in ANY form, dried included', () => {
    // Dried ginger is PERMITTED and therefore untagged — this reads the
    // ingredient name, so the hint stays completely separate from the rule.
    expect(scanSuggestsTradition([...ALLIUMS, ing('dried ginger', null)])).toBe(true);
    expect(scanSuggestsTradition([...ALLIUMS, ing('Ginger Powder', null)])).toBe(true);
    expect(scanSuggestsTradition([...ALLIUMS, ing('ginger root', 'other_root_veg')])).toBe(true);
  });

  it('does not count gingerbread', () => {
    expect(scanSuggestsTradition([...ALLIUMS, ing('gingerbread crumb', null)])).toBe(false);
  });

  it('handles an empty or missing scan', () => {
    expect(scanSuggestsTradition([])).toBe(false);
    expect(scanSuggestsTradition(null)).toBe(false);
  });
});

describe('flagSuggestsTradition — the user-action trigger', () => {
  it('fires for the ingredients that genuinely imply a tradition', () => {
    for (const t of ['onion', 'garlic', 'potato', 'other_root_veg', 'brinjal_figs', 'sprouted_pulses']) {
      expect(flagSuggestsTradition(t), t).toBe(true);
    }
  });

  it('does NOT fire for mushroom or honey', () => {
    // Most people who say "I don't eat mushroom" dislike mushrooms, and
    // "I don't eat honey" is usually vegan. Answering "are you Jain?" to
    // either reads as a non-sequitur.
    expect(flagSuggestsTradition('mushroom')).toBe(false);
    expect(flagSuggestsTradition('honey')).toBe(false);
    expect(flagSuggestsTradition('peanut')).toBe(false);
  });
});

describe('eligibility', () => {
  it('never asks someone who already has a tradition', () => {
    expect(traditionAskEligible({})).toBe(true);
    expect(traditionAskEligible({ religious_overlay: 'jain' })).toBe(false);
    expect(traditionAskEligible({ religious_overlay: 'swaminarayan' })).toBe(false);
  });
});

describe('the ask itself', () => {
  // 2026-08-19: down to 2 buttons (was 3) so a verdict-riding ask has a
  // free 3rd slot for Explain more. Jain/Swaminarayan moved to the
  // buildTraditionWhichAsk follow-up below — never guesses, still offers
  // both, just one tap later for the button-only path.
  it('offers a yes/no and a way out — never guesses a tradition', () => {
    const ask = buildTraditionAsk();
    expect(ask.buttons.map((b) => b.id)).toEqual([TRADITION_YES, TRADITION_NEITHER]);
    for (const b of ask.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
  });

  it('reads as a follow-up when the user just flagged something', () => {
    expect(buildTraditionAsk({ justFlagged: 'garlic' }).body).toContain('avoid garlic');
    expect(buildTraditionAsk({ justFlagged: 'other_root_veg' }).body).toContain('other root veg');
  });

  it('explains itself when raised off a scan instead', () => {
    expect(buildTraditionAsk().body).toContain('onion, garlic');
  });
});

describe('the "which one?" follow-up', () => {
  it('offers BOTH traditions, no way out (that already happened at the opener)', () => {
    const which = buildTraditionWhichAsk();
    expect(which.buttons.map((b) => b.id)).toEqual([TRADITION_JAIN, TRADITION_BAPS]);
    for (const b of which.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
  });
});

describe('resolving a pick', () => {
  it('maps each button to an overlay', () => {
    expect(resolveTraditionPick(TRADITION_JAIN)).toEqual({ religious_overlay: 'jain' });
    expect(resolveTraditionPick(TRADITION_BAPS)).toEqual({ religious_overlay: 'swaminarayan' });
    expect(resolveTraditionPick(TRADITION_NEITHER)).toEqual({ decline: true });
  });

  it('accepts the typed words too', () => {
    expect(resolveTraditionPick('jain')).toEqual({ religious_overlay: 'jain' });
    expect(resolveTraditionPick('Swaminarayan')).toEqual({ religious_overlay: 'swaminarayan' });
    expect(resolveTraditionPick('baps')).toEqual({ religious_overlay: 'swaminarayan' });
    expect(resolveTraditionPick('neither')).toEqual({ decline: true });
  });

  // 2026-08-19: a typed "I'm Jain" at the OPENING question still resolves
  // straight to the overlay — the two-step dance is a button-UI necessity
  // (WhatsApp's 3-button cap), never forced on someone who typed the
  // answer outright. Covered above; this section covers the NEW third
  // outcome, the button-only path's "yes" step.
  it('maps "Yes, one of these" (tap or typed) to needsFollowUp, not an overlay', () => {
    expect(resolveTraditionPick(TRADITION_YES)).toEqual({ needsFollowUp: true });
    expect(resolveTraditionPick('yes')).toEqual({ needsFollowUp: true });
    expect(resolveTraditionPick('Yes, one of these')).toEqual({ needsFollowUp: true });
  });

  it('returns null for anything else, rather than guessing', () => {
    expect(resolveTraditionPick('maybe')).toBe(null);
    expect(resolveTraditionPick('')).toBe(null);
  });
});

describe('extras', () => {
  it('offers leafy veg to Jain, nothing to Swaminarayan yet', () => {
    expect(traditionExtras('jain')).toEqual(['leafy_veg']);
    expect(traditionExtras('swaminarayan')).toEqual([]);
    expect(traditionExtras('nonsense')).toEqual([]);
  });
});

describe('the decline message', () => {
  it('names phrases that actually work', async () => {
    // A dead-end instruction is worse than none. These are the exact strings
    // the message tells users to say.
    const { parseDietAndAllergiesLocally } = await import('../src/diet-allergy-parser.js');
    expect(TRADITION_DECLINED_TEXT).toContain(`I'm Jain`);
    expect(TRADITION_DECLINED_TEXT).toContain(`I'm Swaminarayan`);
    expect(parseDietAndAllergiesLocally("I'm Jain").diet.religious_overlay).toBe('jain');
    expect(parseDietAndAllergiesLocally("I'm Swaminarayan").diet.religious_overlay).toBe('swaminarayan');
  });
});
