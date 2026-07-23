// ask-events.test.js — P1-71/72. fetch is stubbed — no network.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { logAsk } from '../src/ask-events.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('logAsk', () => {
  it('posts journey=ask, message_type=system, and the given ask_type/ask_outcome', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await logAsk(env, null, '15551234567', 'diet_pick', 'shown');
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/events');
    const body = JSON.parse(opts.body);
    expect(body.journey).toBe('ask');
    expect(body.message_type).toBe('system');
    expect(body.ask_type).toBe('diet_pick');
    expect(body.ask_outcome).toBe('shown');
  });

  it('never throws when fetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await expect(logAsk(env, null, '15551234567', 'category_pick', 'accepted')).resolves.toBeUndefined();
  });

  it('registers with ctx.waitUntil when ctx is provided', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    const ctx = { waitUntil: vi.fn() };
    const task = logAsk(env, ctx, '1', 'kitchen_report_offer', 'declined');
    expect(ctx.waitUntil).toHaveBeenCalledWith(task);
    await task;
  });
});
