// Pure-logic tests for pending-photo.js (fetch is stubbed — no network).
// Supabase rows, not a KV key (2026-08-18 rework) — see the module's own
// header for why: KV's ~60s-minimum edge cache could hide the write from a
// fast follow-up photo, silently skipping the combine.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  writePendingPhoto, readPendingPhoto, deletePendingPhoto, purgeExpiredPendingPhotos,
} from '../src/pending-photo.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('writePendingPhoto', () => {
  it('upserts (resolution=merge-duplicates) into pending_photos with the photo bytes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await writePendingPhoto(env, '15551234567', { base64: 'AAAA', mimeType: 'image/jpeg' });
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/pending_photos');
    expect(opts.method).toBe('POST');
    // The upsert Prefer header is the whole point: re-arming REPLACES the
    // row (one slot per phone), so a third photo never accumulates.
    expect(opts.headers.Prefer).toBe('resolution=merge-duplicates');
    const body = JSON.parse(opts.body);
    expect(body).toMatchObject({
      phone_number: '15551234567',
      base64: 'AAAA',
      mime_type: 'image/jpeg',
    });
    expect(body.expires_at).toBeTruthy();
    // productName/barcode default to null when the caller doesn't have
    // either (2026-08-24, phase 2 of the identity-check spec) — not
    // omitted from the payload, since PostgREST needs the column present
    // to overwrite a previous row's value on re-arm.
    expect(body.product_name).toBeNull();
    expect(body.barcode).toBeNull();
  });

  it('stores productName/barcode when the caller has them', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await writePendingPhoto(env, '15551234567', {
      base64: 'AAAA', mimeType: 'image/jpeg', productName: 'Jules Destrooper Rice Crackers', barcode: '012345678905',
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.product_name).toBe('Jules Destrooper Rice Crackers');
    expect(body.barcode).toBe('012345678905');
  });

  // 10min -> 2min (2026-08-24, docs/SPEC_PHOTO_COMBINE_IDENTITY_CHECK_2026-08-24.md
  // phase 1) — live bug: a 10-minute, product-blind window let an unrelated
  // LATER product silently combine with a stale held photo from an earlier,
  // different scan. This window only needs to span "send a clearer picture"
  // -> someone actually taking that second photo, not a whole shopping trip.
  it('expires_at is 2 min out', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const before = Date.now();
    await writePendingPhoto(env, '15551234567', { base64: 'AAAA', mimeType: 'image/jpeg' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const msOut = new Date(body.expires_at).getTime() - before;
    expect(msOut).toBeGreaterThanOrEqual(2 * 60 * 1000 - 1000);
    expect(msOut).toBeLessThanOrEqual(2 * 60 * 1000 + 1000);
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(writePendingPhoto(env, '15551234567', { base64: 'A', mimeType: 'image/png' })).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(writePendingPhoto(env, '15551234567', { base64: 'A', mimeType: 'image/png' })).resolves.toBe(false);
  });
});

describe('readPendingPhoto — phone-keyed (one slot per phone is correct here)', () => {
  it('queries by phone only, limit 1', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ base64: 'AAAA', mime_type: 'image/jpeg', expires_at: new Date(Date.now() + 60000).toISOString() }],
    });
    vi.stubGlobal('fetch', fetchMock);
    await readPendingPhoto(env, '15551234567');
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain('phone_number=eq.15551234567');
    expect(url).toContain('limit=1');
  });

  it('returns the cached photo as { base64, mimeType, productName: null, barcode: null } when a live row matches with no identity stored', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ base64: 'AAAA', mime_type: 'image/jpeg', expires_at: new Date(Date.now() + 60000).toISOString() }],
    }));
    const photo = await readPendingPhoto(env, '15551234567');
    expect(photo).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg', productName: null, barcode: null });
  });

  // 2026-08-24, phase 2 of the identity-check spec — the round-trip the
  // combine gate (rebuild-food.js) actually depends on.
  it('round-trips productName/barcode when the row carries them', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{
        base64: 'AAAA', mime_type: 'image/jpeg', expires_at: new Date(Date.now() + 60000).toISOString(),
        product_name: 'Jules Destrooper Rice Crackers', barcode: '012345678905',
      }],
    }));
    const photo = await readPendingPhoto(env, '15551234567');
    expect(photo.productName).toBe('Jules Destrooper Rice Crackers');
    expect(photo.barcode).toBe('012345678905');
  });

  it('returns null when no row matches (empty array)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    expect(await readPendingPhoto(env, '15551234567')).toBeNull();
  });

  it('returns null for an expired row, even though it still exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ base64: 'AAAA', mime_type: 'image/jpeg', expires_at: new Date(Date.now() - 1000).toISOString() }],
    }));
    expect(await readPendingPhoto(env, '15551234567')).toBeNull();
  });

  it('returns null, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(readPendingPhoto(env, '15551234567')).resolves.toBeNull();
  });

  it('returns null, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(readPendingPhoto(env, '15551234567')).resolves.toBeNull();
  });
});

describe('deletePendingPhoto — consume a combined row', () => {
  it('DELETEs by phone, returns true on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await deletePendingPhoto(env, '15551234567');
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/pending_photos?phone_number=eq.15551234567');
    expect(opts.method).toBe('DELETE');
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(deletePendingPhoto(env, '15551234567')).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(deletePendingPhoto(env, '15551234567')).resolves.toBe(false);
  });
});

describe('purgeExpiredPendingPhotos — cron', () => {
  it('DELETEs rows past expires_at', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await purgeExpiredPendingPhotos(env);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/rest/v1/pending_photos?expires_at=lt.');
    expect(opts.method).toBe('DELETE');
  });

  it('never throws on an HTTP error or a network rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(purgeExpiredPendingPhotos(env)).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await expect(purgeExpiredPendingPhotos(env)).resolves.toBeUndefined();
  });
});
