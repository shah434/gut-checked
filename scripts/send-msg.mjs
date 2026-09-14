// ============================================
// scripts/send-msg.mjs — post a synthetic WhatsApp webhook to STAGING.
//
//   node scripts/send-msg.mjs <phone> "<text>"
//   node scripts/send-msg.mjs <phone> --tap "<button-or-row-id>"
//
// Drives the real worker with no phone and no WhatsApp account: the reply
// goes out through Meta (and fails, for a made-up number) but its text is
// logged by LOG_REPLIES — read it with scripts/read-replies.mjs.
//
// STAGING ONLY. The URL is hardcoded for that reason; prod has APP_SECRET
// signature checking and real users on the other end.
// ============================================
const URL_STAGING = 'https://asksamta-ingredient-staging.greenbitenyc.workers.dev/';

const [phone, ...rest] = process.argv.slice(2);
if (!phone || !rest.length) {
  console.error('usage: node scripts/send-msg.mjs <phone> "<text>" | --tap "<id>"');
  process.exit(1);
}
const isTap = rest[0] === '--tap';
const payloadText = isTap ? rest[1] : rest.join(' ');
const id = `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

// A tap arrives as an `interactive` message whose reply id IS the option's own
// name (CLAUDE.md: never number a user-facing option list) — worker.js
// normalizes it to text before anything else runs.
const message = isTap
  ? { from: phone, id, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: payloadText, title: payloadText } } }
  : { from: phone, id, type: 'text', text: { body: payloadText } };

const res = await fetch(URL_STAGING, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] }),
});
console.log(`sent ${isTap ? 'tap' : 'text'} "${payloadText}" as ${phone} → HTTP ${res.status}`);
