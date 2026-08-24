// Pure-logic tests for scan-history.js (fetch is stubbed — no network).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { logScanHistory, deleteScanHistory } from '../src/scan-history.js';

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

  it('includes blur_score when a decodable JPEG base64 is passed (C1 telemetry)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    // Build a real tiny flat-white JPEG so the pure-JS decode path runs for real.
    const { encode } = await import('jpeg-js');
    const size = 64;
    const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
    const { data: jpegBytes } = encode({ data: rgba, width: size, height: size }, 90);
    let binary = '';
    for (let i = 0; i < jpegBytes.length; i += 8192) {
      binary += String.fromCharCode(...jpegBytes.subarray(i, i + 8192));
    }

    await logScanHistory(env, null, '15551234567', { input_kind: 'label_photo', verdict: 'safe' }, btoa(binary));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(typeof body.blur_score).toBe('number');
    expect(body.blur_score).toBeLessThan(1); // a flat field has ~zero sharpness
  });

  it('omits blur_score when no base64 is passed (text questions)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await logScanHistory(env, null, '15551234567', { input_kind: 'text_question', verdict: 'safe' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.blur_score).toBeUndefined();
  });

  it('omits blur_score (never throws) when the base64 is undecodable', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await logScanHistory(env, null, '15551234567', { input_kind: 'label_photo', verdict: 'safe' }, 'AAAA');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.blur_score).toBeUndefined();
  });
});

describe('deleteScanHistory', () => {
  it('DELETEs by phone, returns true on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await deleteScanHistory(env, '15551234567');
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/scan_history?phone=eq.15551234567');
    expect(opts.method).toBe('DELETE');
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(deleteScanHistory(env, '15551234567')).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(deleteScanHistory(env, '15551234567')).resolves.toBe(false);
  });
});
