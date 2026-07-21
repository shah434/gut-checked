// ============================================
// normalize-profile.test.js — normalizeUserProfile() back-fills the legacy
// community/strictness in-memory fields from the pivot columns when the old
// ones were dropped (staging), so legacy read sites keep working. Cross-schema
// safety net for the data-layer migration.
// ============================================
import { describe, it, expect } from 'vitest';
import { normalizeUserProfile } from '../src/database.js';

describe('normalizeUserProfile', () => {
  it('back-fills community=jain and strictness from the pivot columns (staging)', () => {
    const u = normalizeUserProfile({ religious_overlay: 'jain', overlay_strictness: 'moderate' });
    expect(u.community).toBe('jain');
    expect(u.strictness).toBe('moderate');
  });

  it('maps swaminarayan overlay to the legacy baps community', () => {
    expect(normalizeUserProfile({ religious_overlay: 'swaminarayan' }).community).toBe('baps');
  });

  it('leaves community unset for a non-jain/non-baps overlay (default lens)', () => {
    const u = normalizeUserProfile({ religious_overlay: 'halal' });
    expect(u.community).toBeUndefined();
  });

  it('never overwrites a live legacy value (prod still has the old columns)', () => {
    const u = normalizeUserProfile({ community: 'jain', strictness: 'strict', religious_overlay: 'nong', overlay_strictness: 'flex' });
    expect(u.community).toBe('jain');
    expect(u.strictness).toBe('strict');
  });

  it('no pivot columns present → unchanged (legacy-only prod row)', () => {
    const u = normalizeUserProfile({ community: 'jain', strictness: 'flex' });
    expect(u).toEqual({ community: 'jain', strictness: 'flex' });
  });

  it('handles null user without throwing', () => {
    expect(normalizeUserProfile(null)).toBeNull();
  });
});
