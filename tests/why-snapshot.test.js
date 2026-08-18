// Pure-logic tests for why-snapshot.js (fetch is stubbed — no network).
// Per-scan Supabase rows, not a KV key (2026-08-17 rework) — see the
// module's own header for the two live bugs that caused it: Cloudflare
// KV's ~60s-minimum edge cache serving a stale snapshot after a fast tap,
// and a single shared `why:<phone>` slot answering the wrong scan's data.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  writeWhySnapshot, readWhySnapshot, readLatestWhySnapshot,
  deleteWhySnapshots, purgeExpiredWhySnapshots, generateWhySnapshotId,
} from '../src/why-snapshot.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('generateWhySnapshotId', () => {
  it('returns a real UUID, different every call', () => {
    const a = generateWhySnapshotId();
    const b = generateWhySnapshotId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});

describe('writeWhySnapshot', () => {
  it('posts to why_snapshots and returns the scan_id on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const scanId = await writeWhySnapshot(env, '15551234567', Date.now(), { productName: 'Gummy Bears' });
    expect(scanId).toMatch(/^[0-9a-f-]{36}$/i);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/why_snapshots');
    expect(opts.method).toBe('POST');
    const body = JSON.parse(opts.body);
    expect(body.scan_id).toBe(scanId);
    expect(body.phone_number).toBe('15551234567');
    expect(body.payload).toEqual({ productName: 'Gummy Bears' });
  });

  it('uses a pre-generated scanId when the caller needs it before the write (a button already sent)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const scanId = await writeWhySnapshot(env, '15551234567', Date.now(), { productName: 'X' }, 'fixed-id-123');
    expect(scanId).toBe('fixed-id-123');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.scan_id).toBe('fixed-id-123');
  });

  it('expires_at is 24h after scannedAt', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const scannedAt = Date.now();
    await writeWhySnapshot(env, '15551234567', scannedAt, {});
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const gotMs = new Date(body.expires_at).getTime() - new Date(body.scanned_at).getTime();
    expect(gotMs).toBe(24 * 60 * 60 * 1000);
  });

  it('returns null, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(writeWhySnapshot(env, '15551234567', Date.now(), {})).resolves.toBeNull();
  });

  it('returns null, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(writeWhySnapshot(env, '15551234567', Date.now(), {})).resolves.toBeNull();
  });
});

describe('readWhySnapshot — scan-specific (a tapped "Explain more" button)', () => {
  it('filters by BOTH scan_id and phone_number — a guessed/leaked scan_id must never serve a different phone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ payload: { productName: 'X' }, expires_at: new Date(Date.now() + 60000).toISOString() }],
    });
    vi.stubGlobal('fetch', fetchMock);
    await readWhySnapshot(env, '15551234567', 'scan-abc');
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain('scan_id=eq.scan-abc');
    expect(url).toContain('phone_number=eq.15551234567');
  });

  it('returns the payload when a live row matches', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ payload: { productName: 'Gummy Bears' }, expires_at: new Date(Date.now() + 60000).toISOString() }],
    }));
    const payload = await readWhySnapshot(env, '15551234567', 'scan-abc');
    expect(payload).toEqual({ productName: 'Gummy Bears' });
  });

  it('returns null when no row matches (empty array)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    expect(await readWhySnapshot(env, '15551234567', 'scan-abc')).toBeNull();
  });

  it('returns null for an expired row, even though it still exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ payload: { productName: 'Old' }, expires_at: new Date(Date.now() - 1000).toISOString() }],
    }));
    expect(await readWhySnapshot(env, '15551234567', 'scan-abc')).toBeNull();
  });

  it('returns null, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(readWhySnapshot(env, '15551234567', 'scan-abc')).resolves.toBeNull();
  });

  it('returns null, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(readWhySnapshot(env, '15551234567', 'scan-abc')).resolves.toBeNull();
  });
});

describe('readLatestWhySnapshot — bare typed "why"/"details" fallback', () => {
  it('queries by phone only, newest first', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ payload: { productName: 'X' }, expires_at: new Date(Date.now() + 60000).toISOString() }],
    });
    vi.stubGlobal('fetch', fetchMock);
    await readLatestWhySnapshot(env, '15551234567');
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain('phone_number=eq.15551234567');
    expect(url).toContain('order=created_at.desc');
    expect(url).toContain('limit=1');
  });

  it('returns null when nothing has ever been scanned', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    expect(await readLatestWhySnapshot(env, '15551234567')).toBeNull();
  });

  it('returns null for an expired newest row', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ payload: {}, expires_at: new Date(Date.now() - 1000).toISOString() }],
    }));
    expect(await readLatestWhySnapshot(env, '15551234567')).toBeNull();
  });
});

describe('deleteWhySnapshots — reset/clean-slate', () => {
  it('DELETEs by phone, returns true on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await deleteWhySnapshots(env, '15551234567');
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/why_snapshots?phone_number=eq.15551234567');
    expect(opts.method).toBe('DELETE');
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(deleteWhySnapshots(env, '15551234567')).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(deleteWhySnapshots(env, '15551234567')).resolves.toBe(false);
  });
});

describe('purgeExpiredWhySnapshots — cron', () => {
  it('DELETEs rows past expires_at', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await purgeExpiredWhySnapshots(env);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/rest/v1/why_snapshots?expires_at=lt.');
    expect(opts.method).toBe('DELETE');
  });

  it('never throws on an HTTP error or a network rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(purgeExpiredWhySnapshots(env)).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await expect(purgeExpiredWhySnapshots(env)).resolves.toBeUndefined();
  });
});
