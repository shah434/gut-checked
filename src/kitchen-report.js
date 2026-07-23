// ============================================
// kitchen-report.js — P1-56 (docs/PRD.md F5). "You've checked 5 products —
// want your kitchen report?" A free-form summary (scans, top concern, one
// safe-swap suggestion, share hook), not a template — offered once at the
// 5th lifetime scan, reachable anytime after via "kitchen report" / menu.
// ============================================

import { callClaude } from './claude.js';
import { TAGS } from './watchlist.js';

function humanizeTag(tag) {
  return (tag || '').replace(/_/g, ' ');
}

// Count-only query (Prefer: count=exact) — no rows fetched, just the total
// row count from the Content-Range response header. Used BEFORE this scan's
// row is inserted, so "prior count + 1" is this scan's own lifetime number
// without racing the (fire-and-forget) insert that logs it.
export async function getLifetimeScanCount(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/scan_history?phone=eq.${encodeURIComponent(phone)}&select=id&limit=1`,
      {
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
          Prefer: 'count=exact',
        },
      }
    );
    if (!res.ok) {
      console.log(`[kitchen_report] count_http_error status=${res.status}`);
      return 0;
    }
    const range = res.headers.get('content-range'); // "0-0/17"
    const total = range ? parseInt(range.split('/')[1], 10) : NaN;
    return Number.isFinite(total) ? total : 0;
  } catch (err) {
    console.log(`[kitchen_report] count_error err=${err.message}`);
    return 0;
  }
}

// Fetch up to 200 most-recent scan_history rows for this phone, plus the
// TRUE lifetime total (Prefer: count=exact, same header as
// getLifetimeScanCount) — one request covers both, so the report's
// headline number is always the real total even when the row cap is hit.
export async function fetchScanHistoryRows(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/scan_history?phone=eq.${encodeURIComponent(phone)}&select=flagged_tags,verdict,scanned_at&order=scanned_at.desc&limit=200`,
      {
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
          Prefer: 'count=exact',
        },
      }
    );
    if (!res.ok) {
      console.log(`[kitchen_report] fetch_http_error status=${res.status}`);
      return { total: 0, rows: [] };
    }
    const range = res.headers.get('content-range');
    const total = range ? parseInt(range.split('/')[1], 10) : NaN;
    const rows = await res.json();
    return { total: Number.isFinite(total) ? total : (Array.isArray(rows) ? rows.length : 0), rows: Array.isArray(rows) ? rows : [] };
  } catch (err) {
    console.log(`[kitchen_report] fetch_error err=${err.message}`);
    return { total: 0, rows: [] };
  }
}

// Pure — given scan_history rows (each with flagged_tags: string[]), return
// the most frequently flagged tag and how many scans it appeared in, or
// null if nothing was ever flagged. Ties break toward whichever tag was
// seen FIRST in the given row order — callers pass rows most-recent-first,
// so a tie favors the more recent concern.
export function computeTopConcern(rows) {
  const counts = new Map();
  for (const row of rows) {
    const tags = Array.isArray(row?.flagged_tags) ? row.flagged_tags : [];
    for (const tag of new Set(tags.filter(Boolean))) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  let best = null;
  for (const [tag, count] of counts) {
    if (!best || count > best.count) best = { tag, count };
  }
  return best;
}

// One grounded, best-effort sentence suggesting a swap for the top concern.
// Null-sentinel contract (same as every other callClaude site): a failure
// just means the report ships without a swap line, never a fabricated one.
async function suggestSwap(tagId, env) {
  const label = humanizeTag(tagId);
  const aliases = TAGS[tagId]?.aliases?.slice(0, 3).join(', ') || '';
  const raw = await callClaude(
    [{ role: 'user', content: `Most common flagged ingredient: ${label}${aliases ? ` (label names: ${aliases})` : ''}` }],
    'You help an Indian-diaspora shopper avoid one specific flagged ingredient. In ONE short, concrete sentence, suggest a realistic swap or what to look for instead on a label. No disclaimers, no "consult a doctor", no more than 25 words.',
    env,
    80
  );
  return raw ? raw.trim() : null;
}

// The full report message, fetching its own data. The "top concern" only
// needs to be representative, not exhaustive, for a user with hundreds of
// scans — fetchScanHistoryRows's 200-row cap is fine for that.
export async function buildKitchenReportText(phone, env) {
  const { total, rows } = await fetchScanHistoryRows(phone, env);
  if (!total) {
    return `You haven't checked anything with me yet 📋\n\nSend a photo of a label and I'll start building your kitchen report from there.`;
  }

  const concern = computeTopConcern(rows);
  const lines = [`Your kitchen report 📋`, ''];
  lines.push(`You've checked ${total} product${total === 1 ? '' : 's'} with me.`);

  if (concern) {
    const label = humanizeTag(concern.tag);
    lines.push(`Top concern: ${label} — flagged in ${concern.count} of ${rows.length} recent scan${rows.length === 1 ? '' : 's'}.`);
    const swap = await suggestSwap(concern.tag, env);
    if (swap) lines.push(`Try this: ${swap}`);
  } else {
    lines.push(`Nothing's been flagged yet — everything you've scanned has checked out clean.`);
  }

  lines.push('');
  lines.push(`Know someone who'd find this useful? Forward me their way 🙏🏾`);
  return lines.join('\n');
}
