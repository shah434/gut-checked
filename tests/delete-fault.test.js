// delete-fault.test.js — row 12.3.7, wired 2026-09-17.
//
// "Force the Supabase delete to fail — the user must NOT be told they were
// deleted." Reading the code said it was right; reading the code is the same
// half-proof that left B1 open for weeks, and TEST_FAIL_WRITES only ever
// injected faults into updateUser, so the branch had never actually run.
//
// A SECOND reserved prefix is what makes this testable: the delete path calls
// updateUser first (resolveDeleteConfirm clears pending_action before
// deleting), so a phone whose every write fails could never reach the code
// under test. On 1999995502 writes succeed and only the DELETE fails — the
// real-world shape, where Supabase answers the PATCH and rejects the DELETE.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { deleteUser, updateUser } from '../src/database.js';

const ON = { TEST_FAIL_WRITES: 'true', SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'k' };
const DELETE_FAULT = '19999955021';
const WRITE_FAULT = '19999955011';
const ORDINARY = '19999961101';

let fetchSpy;
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // Any real network call here is a failure of the guard, not a test setup gap.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('network reached — the fault guard did not fire');
  });
});
afterEach(() => vi.restoreAllMocks());

describe('12.3.7 — the injected delete failure', () => {
  it('returns false without touching the network', async () => {
    expect(await deleteUser(DELETE_FAULT, ON)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('leaves ordinary WRITES un-short-circuited on that same phone', async () => {
    // The whole point of the second prefix. The write-fault guard returns
    // BEFORE any fetch, so "it reached the network" is exactly the assertion —
    // whether Supabase then succeeds is not this test's business. If this ever
    // starts failing, the profile can no longer be set up and 12.3.7 becomes
    // untestable again, which is how it sat unproven for weeks.
    fetchSpy.mockImplementation(async () => new Response('[]', { status: 200 }));
    await updateUser(DELETE_FAULT, { base_diet: 'vegan' }, ON);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('does not fire when the flag is off — prod is off by explicit value', async () => {
    fetchSpy.mockImplementation(async () => new Response(null, { status: 204 }));
    await deleteUser(DELETE_FAULT, { ...ON, TEST_FAIL_WRITES: 'false' });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('does not fire for a phone outside the reserved prefix', async () => {
    fetchSpy.mockImplementation(async () => new Response(null, { status: 204 }));
    await deleteUser(ORDINARY, ON);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('keeps the two prefixes independent', async () => {
    // The write-fault prefix must not also kill deletes, or the two rows
    // (B1 and 12.3.7) could not be exercised separately.
    fetchSpy.mockImplementation(async () => new Response(null, { status: 204 }));
    await deleteUser(WRITE_FAULT, ON);
    expect(fetchSpy).toHaveBeenCalled();
  });
});
