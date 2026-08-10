// ============================================
// ingredient-tips.test.js — proactive "did you know" nudges.
// pickTipTag/renderTip/isEligibleForTip are pure (CLAUDE.md convention:
// tested directly, exhaustively). dispatchIngredientTips is network
// orchestration — mocked here for the CONTRACT (cooldown enforced, tag
// picked from the right user, send-then-record ordering), the same
// exception used for swap-suggestions.js's suggestSwap tonight; the actual
// Supabase/WhatsApp calls are exercised live, not here.
// ============================================
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/database.js', () => ({
  fetchTipCandidates: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('../src/scan-history.js', () => ({
  fetchRecentFlaggedTags: vi.fn(),
}));
vi.mock('../src/whatsapp.js', () => ({
  sendMessage: vi.fn(),
}));

import { fetchTipCandidates, updateUser } from '../src/database.js';
import { fetchRecentFlaggedTags } from '../src/scan-history.js';
import { sendMessage } from '../src/whatsapp.js';
import {
  TIP_TEXT, pickTipTag, renderTip, isEligibleForTip,
  SESSION_WINDOW_MS, COOLDOWN_MS, dispatchIngredientTips,
} from '../src/ingredient-tips.js';

describe('TIP_TEXT content', () => {
  it('every entry is non-trivial prose, not a placeholder', () => {
    for (const [tag, text] of Object.entries(TIP_TEXT)) {
      expect(text.length, tag).toBeGreaterThan(60);
      expect(text, tag).not.toMatch(/^TODO|^TBD|^placeholder/i);
    }
  });
});

describe('pickTipTag', () => {
  it('picks the first tag with a tip from the most recent scan', () => {
    expect(pickTipTag([['unrelated_tag', 'palm_oil'], ['msg']])).toBe('palm_oil');
  });

  it('falls through to an older scan when the newest has no tip-worthy tag', () => {
    expect(pickTipTag([['unrelated_tag'], ['gelatin']])).toBe('gelatin');
  });

  it('returns null when nothing scanned has a tip', () => {
    expect(pickTipTag([['unrelated_tag'], ['another_unrelated']])).toBeNull();
    expect(pickTipTag([])).toBeNull();
    expect(pickTipTag(null)).toBeNull();
  });
});

describe('renderTip', () => {
  it('prefixes the glyph and the tip text', () => {
    expect(renderTip('palm_oil')).toBe(`💡 Did you know? ${TIP_TEXT.palm_oil}`);
  });

  it('returns null for an unknown tag', () => {
    expect(renderTip('not_a_real_tag')).toBeNull();
  });
});

describe('isEligibleForTip', () => {
  const now = Date.now();

  it('rejects a user with no last_message_at', () => {
    expect(isEligibleForTip({}, now)).toBe(false);
  });

  it('accepts a user well inside the session window with no prior tip', () => {
    const user = { last_message_at: new Date(now - 60 * 60 * 1000).toISOString() };
    expect(isEligibleForTip(user, now)).toBe(true);
  });

  it('rejects a user whose session closed (last message > 23h ago)', () => {
    const user = { last_message_at: new Date(now - (SESSION_WINDOW_MS + 60 * 1000)).toISOString() };
    expect(isEligibleForTip(user, now)).toBe(false);
  });

  it('accepts right at the edge, rejects just past it', () => {
    const edge = { last_message_at: new Date(now - SESSION_WINDOW_MS).toISOString() };
    expect(isEligibleForTip(edge, now)).toBe(true);
    const pastEdge = { last_message_at: new Date(now - SESSION_WINDOW_MS - 1).toISOString() };
    expect(isEligibleForTip(pastEdge, now)).toBe(false);
  });

  it('rejects a user still inside the cooldown, even with an open session', () => {
    const user = {
      last_message_at: new Date(now - 60 * 1000).toISOString(),
      last_ingredient_tip_at: new Date(now - (COOLDOWN_MS - 60 * 1000)).toISOString(),
    };
    expect(isEligibleForTip(user, now)).toBe(false);
  });

  it('accepts once the cooldown has fully elapsed', () => {
    const user = {
      last_message_at: new Date(now - 60 * 1000).toISOString(),
      last_ingredient_tip_at: new Date(now - (COOLDOWN_MS + 60 * 1000)).toISOString(),
    };
    expect(isEligibleForTip(user, now)).toBe(true);
  });
});

describe('dispatchIngredientTips — orchestration', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends to an eligible user with a tip-worthy scan, then records it', async () => {
    fetchTipCandidates.mockResolvedValue([{ phone_number: '111', last_message_at: new Date().toISOString(), last_ingredient_tip_at: null }]);
    fetchRecentFlaggedTags.mockResolvedValue([['palm_oil']]);
    sendMessage.mockResolvedValue(undefined);
    updateUser.mockResolvedValue(undefined);

    await dispatchIngredientTips({});

    expect(sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Palm oil'), {});
    expect(updateUser).toHaveBeenCalledWith('111', { last_ingredient_tip_at: expect.any(String) }, {});
  });

  it('skips a user still in cooldown, no send attempted', async () => {
    const now = new Date();
    fetchTipCandidates.mockResolvedValue([{
      phone_number: '111',
      last_message_at: now.toISOString(),
      last_ingredient_tip_at: new Date(now.getTime() - 60 * 1000).toISOString(),
    }]);

    await dispatchIngredientTips({}, now);

    expect(fetchRecentFlaggedTags).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('skips a user with no tip-worthy scanned tag, does not record a tip', async () => {
    fetchTipCandidates.mockResolvedValue([{ phone_number: '111', last_message_at: new Date().toISOString() }]);
    fetchRecentFlaggedTags.mockResolvedValue([['unrelated_tag']]);

    await dispatchIngredientTips({});

    expect(sendMessage).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('one send failure does not stop the rest of the batch', async () => {
    fetchTipCandidates.mockResolvedValue([
      { phone_number: '111', last_message_at: new Date().toISOString() },
      { phone_number: '222', last_message_at: new Date().toISOString() },
    ]);
    fetchRecentFlaggedTags.mockResolvedValue([['gelatin']]);
    sendMessage.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(undefined);

    await dispatchIngredientTips({});

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(updateUser).toHaveBeenCalledTimes(1); // only the successful send got recorded
  });
});
