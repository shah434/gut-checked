// ============================================
// edit-events.test.js — per-rule profile-edit telemetry (migration 019).
//
// Two things are being pinned here, and only one of them is the happy path:
//
//   1. the SHAPE (one row per rule, correct action/source), because the whole
//      point is that a group-by answers "what got dropped" — a row that
//      lumps three rules into one string can't.
//   2. that a term the user TYPED can never reach the table unsanitized. This
//      is the only place in the app that sends any fragment of a user's
//      message to Supabase, and events.js's own contract is that raw message
//      text never leaves the request.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { logProfileEdit, sanitizeTerm } from '../src/edit-events.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

function mockInserts() {
  const rows = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    rows.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({}) };
  }));
  return rows;
}

afterEach(() => vi.unstubAllGlobals());

describe('logProfileEdit — one row per rule', () => {
  it('writes a row per rule, tagged with its action and source', async () => {
    const rows = mockInserts();
    await logProfileEdit(env, null, '15551234567', 'conversational', {
      flagged: ['category:peanut', 'lactose'],
      untrackable: ['celery'],
    });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.journey === 'profile_edit' && r.message_type === 'system')).toBe(true);
    expect(rows.every((r) => r.edit_source === 'conversational')).toBe(true);
    // Order-independent: the rows are written concurrently and each awaits its
    // own hashPhone, so they can land in any order. Asserting a fixed order
    // here was flaky ~1 run in 3 — and order carries no meaning, since every
    // consumer of this table is a group-by.
    expect(rows.map((r) => `${r.edit_action}:${r.edit_rule}`).sort()).toEqual([
      'flagged:category:peanut',
      'flagged:lactose',
      'untrackable:celery',
    ].sort());
  });

  // planUnflag reports these as { rule, heldBy } objects rather than bare ids.
  it('accepts planUnflag\'s object shape as well as bare ids', async () => {
    const rows = mockInserts();
    await logProfileEdit(env, null, '15551234567', 'picker', {
      unflagged: ['lactose'],
      still_flagged: [{ rule: 'category:peanut', heldBy: 'Vegetarian' }],
    });
    expect(rows.map((r) => `${r.edit_action}:${r.edit_rule}`).sort()).toEqual([
      'still_flagged:category:peanut',
      'unflagged:lactose',
    ]);
  });

  it('never logs a raw phone number', async () => {
    const rows = mockInserts();
    await logProfileEdit(env, null, '15551234567', 'conversational', { flagged: ['lactose'] });
    expect(JSON.stringify(rows)).not.toContain('15551234567');
    expect(rows[0].phone_hash).toBeTruthy();
  });

  it('writes nothing at all when every bucket is empty', async () => {
    const rows = mockInserts();
    await logProfileEdit(env, null, '15551234567', 'conversational', {
      flagged: [], untrackable: [],
    });
    expect(rows).toEqual([]);
  });

  // Telemetry must never be able to fail a profile write.
  it('never throws when the insert fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    await expect(
      logProfileEdit(env, null, '15551234567', 'conversational', { flagged: ['lactose'] })
    ).resolves.toBeDefined();
  });
});

describe('sanitizeTerm — the only user-typed text that leaves the request', () => {
  it('passes an ordinary food word through', () => {
    expect(sanitizeTerm('celery')).toBe('celery');
    expect(sanitizeTerm('  Durian ')).toBe('durian');
    expect(sanitizeTerm('sweet lime')).toBe('sweet lime');
    expect(sanitizeTerm('cold-pressed oil')).toBe('cold-pressed oil');
  });

  it('replaces anything that does not look like a food name', () => {
    for (const junk of [
      'my number is 5551234567',      // digits
      'call me at foo@bar.com',        // an address
      'a whole sentence about how I feel today which is long',
      '',
      null,
      undefined,
      '<script>alert(1)</script>',
    ]) {
      expect(sanitizeTerm(junk)).toBe('(other)');
    }
  });

  it('caps length', () => {
    expect(sanitizeTerm('a'.repeat(41))).toBe('(other)');
    expect(sanitizeTerm('a'.repeat(40))).toBe('a'.repeat(40));
  });
});
