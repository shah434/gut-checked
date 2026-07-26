// ============================================
// why-snapshot.js — the "why"/"details" KV snapshot (P1-25). Written any
// time a NEW verdict is shown to the user (a fresh scan, or a reissue after
// a profile edit) so a later "why" explains what was actually just shown.
//
// Guards against out-of-order writes: written in the background via
// ctx.waitUntil (never blocks a reply), so two writes for the same phone
// can complete in a different order than they were triggered. `scannedAt`
// is the triggering REQUEST's own timestamp (when it started), not
// write-completion time — refusing to overwrite a newer snapshot with an
// older one fixes the race regardless of which write actually finishes
// last (live-testing bug, 2026-07-25: a Lay's Classic Potato Chips scan's
// "why" showed an unrelated earlier product's breakdown).
//
// Also used to fix a second, related bug: after a conversational profile
// edit ("flag peanut for me") re-issues an updated verdict, that reissue
// used to just SEND the new message without ever updating this snapshot —
// so a later bare "why" kept explaining the ORIGINAL pre-edit verdict
// against the ORIGINAL pre-edit profile (a since-cleared Jain restriction
// reappearing, in one observed case). Every caller that shows the user a
// new verdict — a fresh scan OR a reissue — must call this.
// ============================================

// How long after a scan a profile edit ("flag peanut for me") still
// reissues that scan's verdict (P1-35 in-flow correction). The snapshot
// itself lives 24h (the KV TTL above) so a bare "why"/"details" keeps
// working all day — but reissuing a verdict UNPROMPTED on any edit within
// that whole window was surprising in practice: an edit made long after the
// scan (a different session, unrelated testing) doesn't read as "correcting
// what I'm looking at right now," it reads as the bot randomly resurfacing
// an old product. Narrower window, same snapshot.
const REISSUE_WINDOW_MS = 15 * 60 * 1000;

export function isWithinReissueWindow(scannedAt) {
  return typeof scannedAt === 'number' && (Date.now() - scannedAt) <= REISSUE_WINDOW_MS;
}

export async function writeWhySnapshot(env, phone, scannedAt, payload) {
  try {
    const raw = await env.KV.get(`why:${phone}`);
    const existing = raw ? JSON.parse(raw) : null;
    if (existing?.scannedAt && existing.scannedAt > scannedAt) {
      console.log(`[why] skip_stale_write existing=${existing.scannedAt} incoming=${scannedAt}`);
      return;
    }
    await env.KV.put(`why:${phone}`, JSON.stringify({ ...payload, scannedAt }), { expirationTtl: 86400 });
  } catch (err) {
    console.log(`[why] snapshot_write_error err=${err.message}`);
  }
}
