// ============================================
// scan-list.js — item 4 (UX review #6). A mid-session view between the
// 3-item Pantry Check and the 5-scan Kitchen Report: "what have I checked
// so far" on demand, any time, not tied to a mission or a milestone.
//
// Keyword-triggered (same convention as "kitchen report"/"my profile" in
// commands.js) rather than window/count-triggered — a user is as likely
// to ask this 23 hours after their last scan, picking a conversation back
// up, as they are mid-grocery-run. A short abbreviated list (product +
// verdict symbol), not the Kitchen Report's narrative summary — those
// stay deliberately different shapes for different asks.
// ============================================

import { SYMBOL } from './verdict.js';

const RECENT_SCANS_LIMIT = 10;

// Fetch the most recent scan_history rows with enough to render a short
// list. Same table/shape as kitchen-report.js's fetchScanHistoryRows, just
// a smaller page and product_name added — kept separate rather than widen
// the shared query, since kitchen-report.js's 200-row page exists for a
// different purpose (computeTopConcern needs volume, this needs recency).
async function fetchRecentScans(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/scan_history?phone=eq.${encodeURIComponent(phone)}&select=product_name,verdict,scanned_at&order=scanned_at.desc&limit=${RECENT_SCANS_LIMIT}`,
      {
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
        },
      }
    );
    if (!res.ok) {
      console.log(`[scan_list] fetch_http_error status=${res.status}`);
      return [];
    }
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.log(`[scan_list] fetch_error err=${err.message}`);
    return [];
  }
}

// verdict on a scan_history row is 'safe'|'not_safe'|'uncertain' (verdict
// mode) or 'disclosure_only' (no profile set yet, P1-22) — SYMBOL only
// covers the first three, so disclosure_only gets its own neutral marker
// rather than a lookup miss rendering as "undefined".
function symbolFor(verdict) {
  return SYMBOL[verdict] || '•';
}

export async function buildRecentScansText(phone, env) {
  const rows = await fetchRecentScans(phone, env);
  if (!rows.length) {
    return `You haven't checked anything with me yet 📋\n\nSend a photo of a label and I'll start tracking your scans here.`;
  }

  const lines = [`Your recent scans 📋`, ''];
  for (const row of rows) {
    const name = row.product_name || 'Unnamed product';
    lines.push(`${symbolFor(row.verdict)} ${name}`);
  }
  lines.push('');
  lines.push(`Say "why" after any fresh scan for details, or "kitchen report" for the bigger picture.`);
  return lines.join('\n');
}
