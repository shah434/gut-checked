// ============================================
// database.test.js — pure-branching test for updateUser's KV
// invalidate-vs-merge decision (architecture review #3, KV-invalidate-
// by-default). Everything else in database.js is thin network+KV
// plumbing tested live per CLAUDE.md; this one function got its own test
// because a wrong default here caused a real staleness bug once (see
// updateUser's own comment) and the review specifically asked for one.
// Supabase PATCH is stubbed to always succeed — this test is only about
// the KV branch, not the write-through itself.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { updateUser } from '../src/database.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

function makeKV(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    get: vi.fn(async (key) => store.get(key) ?? null),
    put: vi.fn(async (key, value) => { store.set(key, value); }),
    delete: vi.fn(async (key) => { store.delete(key); }),
    store,
  };
}

function stubSupabaseOk() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => '' })));
}

afterEach(() => vi.unstubAllGlobals());

describe('updateUser — KV invalidate-by-default (architect review #3)', () => {
  it('a profile-identity field (not in MERGE_ONLY_FIELDS) invalidates KV, does not merge', async () => {
    stubSupabaseOk();
    const KV = makeKV({ 'user:+1555': JSON.stringify({ base_diet: 'vegetarian' }) });
    await updateUser('+1555', { base_diet: 'vegan' }, { ...env, KV });
    expect(KV.delete).toHaveBeenCalledWith('user:+1555');
    expect(KV.put).not.toHaveBeenCalled();
  });

  it('an unrecognized NEW field also invalidates by default (the safety fix itself)', async () => {
    stubSupabaseOk();
    const KV = makeKV({ 'user:+1555': JSON.stringify({}) });
    await updateUser('+1555', { some_future_field: 'x' }, { ...env, KV });
    expect(KV.delete).toHaveBeenCalledWith('user:+1555');
    expect(KV.put).not.toHaveBeenCalled();
  });

  it('a known merge-only field (pending_action) merges into the cached user, no invalidate', async () => {
    stubSupabaseOk();
    const KV = makeKV({ 'user:+1555': JSON.stringify({ base_diet: 'vegan', pending_action: null }) });
    await updateUser('+1555', { pending_action: { need: 'city' } }, { ...env, KV });
    expect(KV.delete).not.toHaveBeenCalled();
    const [, written] = KV.put.mock.calls[0];
    expect(JSON.parse(written)).toEqual({ base_diet: 'vegan', pending_action: { need: 'city' } });
  });

  it('mixing a merge-only field with a profile field invalidates (worst case wins)', async () => {
    stubSupabaseOk();
    const KV = makeKV({ 'user:+1555': JSON.stringify({}) });
    await updateUser('+1555', { pending_action: null, base_diet: 'vegan' }, { ...env, KV });
    expect(KV.delete).toHaveBeenCalledWith('user:+1555');
    expect(KV.put).not.toHaveBeenCalled();
  });

  it('a merge-only write with no cached entry yet is a safe no-op (no put, no delete)', async () => {
    stubSupabaseOk();
    const KV = makeKV(); // nothing cached
    await updateUser('+1555', { last_message_at: '2026-07-23T00:00:00Z' }, { ...env, KV });
    expect(KV.get).toHaveBeenCalled();
    expect(KV.put).not.toHaveBeenCalled();
    expect(KV.delete).not.toHaveBeenCalled();
  });

  it('a history-bundle write (buildHistoryUpdate shape) merges, matching today\'s hot-path cost', async () => {
    stubSupabaseOk();
    const KV = makeKV({ 'user:+1555': JSON.stringify({ base_diet: 'vegan' }) });
    await updateUser('+1555', {
      history_1_q: 'q', history_1_a: 'a',
      history_2_q: '', history_2_a: '',
      history_3_q: '', history_3_a: '',
      message_count: 3,
    }, { ...env, KV });
    expect(KV.delete).not.toHaveBeenCalled();
    expect(KV.put).toHaveBeenCalled();
  });
});
