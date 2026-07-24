// scan-list.test.js — item 4 (UX review #6, in-session running scan list).
// buildRecentScansText is fetch-based; stubbed global fetch, same pattern
// as kitchen-report.test.js.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildRecentScansText } from '../src/scan-list.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('buildRecentScansText', () => {
  it('a user with no scan history gets the empty-state message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const out = await buildRecentScansText('15551234567', env);
    expect(out).toContain("haven't checked anything");
  });

  it('lists each product with the right verdict symbol', async () => {
    const rows = [
      { product_name: 'Oreo', verdict: 'safe', scanned_at: '2026-07-23T10:00:00Z' },
      { product_name: 'Lay\'s Chips', verdict: 'not_safe', scanned_at: '2026-07-23T09:00:00Z' },
      { product_name: 'Mystery Snack', verdict: 'uncertain', scanned_at: '2026-07-23T08:00:00Z' },
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
    const out = await buildRecentScansText('15551234567', env);
    expect(out).toContain('✅ Oreo');
    expect(out).toContain("❌ Lay's Chips");
    expect(out).toContain('❓ Mystery Snack');
  });

  it('a disclosure_only verdict (no profile set) gets a neutral marker, not a lookup miss', async () => {
    const rows = [{ product_name: 'Snack', verdict: 'disclosure_only', scanned_at: '2026-07-23T10:00:00Z' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
    const out = await buildRecentScansText('15551234567', env);
    expect(out).toContain('• Snack');
    expect(out).not.toContain('undefined');
  });

  it('a row with no product_name (pre-fix data gap) is filtered out client-side too, not shown as a placeholder', async () => {
    const rows = [
      { product_name: null, verdict: 'safe', scanned_at: '2026-07-23T10:00:00Z' },
      { product_name: 'Real Product', verdict: 'safe', scanned_at: '2026-07-23T09:00:00Z' },
    ];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
    const out = await buildRecentScansText('15551234567', env);
    expect(out).not.toContain('Unnamed product');
    expect(out).toContain('✅ Real Product');
  });

  it('rows with no name at all leave the list empty even if the fetch itself succeeded', async () => {
    const rows = [{ product_name: null, verdict: 'safe', scanned_at: '2026-07-23T10:00:00Z' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => rows }));
    const out = await buildRecentScansText('15551234567', env);
    expect(out).toContain("haven't checked anything");
  });

  it('returns the empty-state message on HTTP error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(buildRecentScansText('15551234567', env)).resolves.toContain("haven't checked anything");
  });

  it('returns the empty-state message on network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(buildRecentScansText('15551234567', env)).resolves.toContain("haven't checked anything");
  });
});
