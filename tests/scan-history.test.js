// Pure-logic tests for scan-history.js (fetch is stubbed — no network).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { logScanHistory } from '../src/scan-history.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('logScanHistory', () => {
  it('never throws or rejects when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(
      logScanHistory(env, null, '15551234567', { input_kind: 'label_photo', verdict: 'safe' })
    ).resolves.toBeUndefined();
  });

  it('never throws when the insert returns an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    await expect(
      logScanHistory(env, null, '15551234567', { input_kind: 'label_photo', verdict: 'safe' })
    ).resolves.toBeUndefined();
  });

  it('posts the RAW phone (this table is user data, not analytics — unlike events.js)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await logScanHistory(env, null, '15551234567', {
      input_kind: 'label_photo', product_name: 'Gummy Bears',
      flagged_tags: ['gelatin'], verdict: 'not_safe', profile_snapshot: ['Vegan'],
    });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/scan_history');
    const body = JSON.parse(opts.body);
    expect(body.phone).toBe('15551234567');
    expect(body.product_name).toBe('Gummy Bears');
    expect(body.flagged_tags).toEqual(['gelatin']);
    expect(body.verdict).toBe('not_safe');
    expect(body.profile_snapshot).toEqual(['Vegan']);
  });

  it('registers the insert with ctx.waitUntil when ctx is provided', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    const ctx = { waitUntil: vi.fn() };
    const task = logScanHistory(env, ctx, '1', { input_kind: 'label_photo', verdict: 'safe' });
    expect(ctx.waitUntil).toHaveBeenCalledWith(task);
    await task;
  });
});
