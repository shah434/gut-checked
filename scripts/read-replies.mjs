// ============================================
// scripts/read-replies.mjs — print the bot's outbound replies from a
// `wrangler tail --env staging --format json` capture.
//
//   npx wrangler tail --env staging --format json > tail.log &
//   node scripts/read-replies.mjs tail.log
//
// Exists because the reply body is JSON-escaped inside a JSON log line
// (see logOutbound in src/whatsapp.js), so a plain grep shows `body=\` and
// nothing else. Pairs with the LOG_REPLIES flag: staging only, never prod.
// ============================================
import { readFile } from 'node:fs/promises';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/read-replies.mjs <tail.log>'); process.exit(1); }

// wrangler --format json pretty-prints each event across many lines, so this
// splits on the closing brace at column 0 rather than parsing line by line.
const raw = await readFile(file, 'utf8');
const chunks = raw.split(/\n(?=\{\n)/).filter((c) => c.trim());
for (const chunk of chunks) {
  let entry;
  try { entry = JSON.parse(chunk); } catch { continue; }
  for (const log of entry.logs ?? []) {
    const msg = (log.message ?? []).join(' ');
    const m = msg.match(/^\[reply\] kind=(\S+) to=(\S+) body=(.*)$/s);
    if (!m) continue;
    const [, kind, to, rawBody] = m;
    let body;
    try { body = JSON.parse(rawBody); } catch { body = rawBody; }
    const when = new Date(log.timestamp ?? Date.now()).toLocaleTimeString();
    console.log(`\n\u2500\u2500 ${when}  ${kind}  \u2192${to} \u2500\u2500\u2500\u2500\u2500`);
    console.log(body);
  }
}
