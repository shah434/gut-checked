// kitchen-report.test.js — P1-56. computeTopConcern is pure; the fetch-based
// functions are tested with a stubbed global fetch (mirrors scan-history.test.js
// and hash-and-claude.test.js's callClaude tests) — no network.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  computeTopConcern, getLifetimeScanCount, fetchScanHistoryRows, buildKitchenReportText,
} from '../src/kitchen-report.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k', ANTHROPIC_KEY: 'test' };

afterEach(() => vi.unstubAllGlobals());

describe('computeTopConcern — pure', () => {
  it('returns null for no rows', () => {
    expect(computeTopConcern([])).toBeNull();
  });

  it('returns null when no row has any flagged tags', () => {
    expect(computeTopConcern([{ flagged_tags: [] }, { flagged_tags: null }])).toBeNull();
  });

  it('picks the most frequently flagged tag across rows', () => {
    const rows = [
      { flagged_tags: ['gelatin'] },
      { flagged_tags: ['gelatin', 'msg'] },
      { flagged_tags: ['msg'] },
      { flagged_tags: ['gelatin'] },
    ];
    expect(computeTopConcern(rows)).toEqual({ tag: 'gelatin', count: 3 });
  });

  it('counts a tag at most once per row even if it appears twice in one row', () => {
    const rows = [{ flagged_tags: ['gelatin', 'gelatin'] }, { flagged_tags: ['msg'] }];
    expect(computeTopConcern(rows)).toEqual({ tag: 'gelatin', count: 1 });
  });

  it('ties break toward the tag seen first in row order (most-recent-first input)', () => {
    const rows = [{ flagged_tags: ['msg'] }, { flagged_tags: ['gelatin'] }];
    expect(computeTopConcern(rows)).toEqual({ tag: 'msg', count: 1 });
  });
});

describe('getLifetimeScanCount', () => {
  it('parses the total from the Content-Range header', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, headers: { get: (h) => (h === 'content-range' ? '0-0/17' : null) },
    }));
    expect(await getLifetimeScanCount('15551234567', env)).toBe(17);
  });

  it('returns 0 on HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, headers: { get: () => null } }));
    expect(await getLifetimeScanCount('15551234567', env)).toBe(0);
  });

  it('returns 0 on network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(getLifetimeScanCount('15551234567', env)).resolves.toBe(0);
  });

  it('returns 0 when the header is missing or unparseable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, headers: { get: () => null } }));
    expect(await getLifetimeScanCount('15551234567', env)).toBe(0);
  });
});

describe('fetchScanHistoryRows', () => {
  it('returns total (from header) and rows (from body)', async () => {
    const rows = [{ flagged_tags: ['gelatin'], verdict: 'not_safe' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: (h) => (h === 'content-range' ? '0-0/1' : null) },
      json: async () => rows,
    }));
    const result = await fetchScanHistoryRows('15551234567', env);
    expect(result.total).toBe(1);
    expect(result.rows).toEqual(rows);
  });

  it('returns empty on HTTP error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    expect(await fetchScanHistoryRows('15551234567', env)).toEqual({ total: 0, rows: [] });
  });

  it('returns empty on network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await expect(fetchScanHistoryRows('15551234567', env)).resolves.toEqual({ total: 0, rows: [] });
  });
});

describe('buildKitchenReportText', () => {
  function mockFetchByHost({ supabaseRows, supabaseTotal, claudeText }) {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('example.test')) {
        return {
          ok: true,
          headers: { get: (h) => (h === 'content-range' ? `0-0/${supabaseTotal}` : null) },
          json: async () => supabaseRows,
        };
      }
      // Anthropic call (claude.js)
      return { status: 200, json: async () => ({ content: [{ text: claudeText }] }) };
    }));
  }

  it('handles a user with zero scans without calling Claude', async () => {
    mockFetchByHost({ supabaseRows: [], supabaseTotal: 0, claudeText: 'unused' });
    const text = await buildKitchenReportText('15551234567', env);
    expect(text).toMatch(/haven't checked anything/i);
  });

  it('reports the top concern and includes a Claude-suggested swap', async () => {
    mockFetchByHost({
      supabaseRows: [
        { flagged_tags: ['gelatin'], verdict: 'not_safe' },
        { flagged_tags: ['gelatin'], verdict: 'not_safe' },
        { flagged_tags: [], verdict: 'safe' },
      ],
      supabaseTotal: 5,
      claudeText: 'Look for gummies labeled "pectin-based" instead.',
    });
    const text = await buildKitchenReportText('15551234567', env);
    expect(text).toContain("You've checked 5 products");
    expect(text).toContain('gelatin');
    expect(text).toContain('Try this: Look for gummies labeled "pectin-based" instead.');
    expect(text.toLowerCase()).toContain('forward');
  });

  it('degrades gracefully (no swap line) when Claude is unavailable, never fabricates one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('example.test')) {
        return {
          ok: true,
          headers: { get: (h) => (h === 'content-range' ? '0-0/3' : null) },
          json: async () => [{ flagged_tags: ['gelatin'], verdict: 'not_safe' }],
        };
      }
      return { status: 529, json: async () => ({ error: { type: 'overloaded_error' } }) };
    }));
    const text = await buildKitchenReportText('15551234567', env);
    expect(text).toContain('Top concern: gelatin');
    expect(text).not.toContain('Try this:');
  });

  it('reports "nothing flagged" when scans exist but nothing was ever flagged', async () => {
    mockFetchByHost({ supabaseRows: [{ flagged_tags: [], verdict: 'safe' }], supabaseTotal: 5, claudeText: 'unused' });
    const text = await buildKitchenReportText('15551234567', env);
    expect(text.toLowerCase()).toContain('nothing');
    expect(text).not.toContain('Try this:');
  });
});
