// ============================================
// scripts/run-scenarios.mjs — drive many test conversations through STAGING
// at once, then print each one as a readable transcript.
//
//   node scripts/run-scenarios.mjs scenarios.json tail.log [gapMs]
//
// Scenario file: [{ id, phone, steps: ["text", {tap:"id"}, {wait: 30000}] }]
// Scenarios run CONCURRENTLY (different phone numbers = different users);
// steps inside one run in order, with `gapMs` between them so a pending
// write always lands before the next message reads it.
//
// Replies are matched back to a scenario by hashing its phone the same way
// the worker does (hashPhone), because logs only ever carry the hash.
// STAGING ONLY — see scripts/send-msg.mjs.
// ============================================
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const URL_STAGING = 'https://asksamta-ingredient-staging.greenbitenyc.workers.dev/';
const [file, tailLog, gapArg] = process.argv.slice(2);
const GAP = Number(gapArg) || 14000;

const hashPhone = (p) => createHash('sha256').update(p || '').digest('hex').slice(0, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scenarios = JSON.parse(await readFile(file, 'utf8'));

async function send(phone, step) {
  const id = `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const message = step.tap
    ? { from: phone, id, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: step.tap, title: step.tap } } }
    : { from: phone, id, type: 'text', text: { body: step.text ?? step } };
  const res = await fetch(URL_STAGING, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] }),
  });
  return res.status;
}

const t0 = Date.now();
await Promise.all(scenarios.map(async (sc, idx) => {
  // Stagger scenario starts so 12 Claude calls don't land in the same second.
  await sleep(idx * 1200);
  for (const step of sc.steps) {
    if (step.wait) { await sleep(step.wait); continue; }
    const label = step.tap ? `[tap] ${step.tap}` : (step.text ?? step);
    const status = await send(sc.phone, step);
    console.log(`  ${sc.id} → ${label}  (${status})`);
    await sleep(GAP);
  }
}));
console.log(`\nall sent in ${Math.round((Date.now() - t0) / 1000)}s — waiting 25s for the last replies…`);
await sleep(25000);

// ── Transcripts ────────────────────────────────────────────────────────────
const raw = await readFile(tailLog, 'utf8');
const chunks = raw.split(/\n(?=\{\n)/).filter((c) => c.trim());
const byHash = new Map(scenarios.map((s) => [hashPhone(s.phone), s.id]));
const out = new Map(scenarios.map((s) => [s.id, []]));

for (const chunk of chunks) {
  let entry; try { entry = JSON.parse(chunk); } catch { continue; }
  for (const log of entry.logs ?? []) {
    const msg = (log.message ?? []).join(' ');
    const m = msg.match(/^\[reply\] kind=(\S+) to=(\S+) body=(.*)$/s);
    if (!m) continue;
    const [, kind, to, rawBody] = m;
    const id = byHash.get(to);
    if (!id) continue;
    let body; try { body = JSON.parse(rawBody); } catch { body = rawBody; }
    out.get(id).push({ ts: log.timestamp, kind, body });
  }
}

let report = '';
for (const sc of scenarios) {
  report += `\n${'='.repeat(70)}\n${sc.id}  (${sc.phone})\n${'='.repeat(70)}\n`;
  const replies = out.get(sc.id).sort((a, b) => a.ts - b.ts);
  if (!replies.length) { report += '  (no replies captured)\n'; continue; }
  for (const r of replies) {
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body, null, 1);
    report += `\n--- ${r.kind} ---\n${text}\n`;
  }
}
console.log(report);
await writeFile(`${tailLog}.report.txt`, report);
