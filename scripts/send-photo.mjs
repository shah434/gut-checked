// ============================================
// scripts/send-photo.mjs — replay a LOCAL photo through the STAGING worker.
//
//   node scripts/send-photo.mjs <phone> <file.jpg> ["caption"]
//
// Uses TEST_IMAGE_HOOK (staging only), which accepts the bytes inline instead
// of resolving a WhatsApp media id — so the whole photo half of
// docs/TEST_PLAN_SCAN.md can run with no phone, repeatedly, on the same file.
//
// Read the reply with scripts/read-replies.mjs, same as the text harness.
// STAGING ONLY, for the reasons in worker.js's comment on the hook.
// ============================================
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const URL_STAGING = 'https://asksamta-ingredient-staging.greenbitenyc.workers.dev/';
const [phone, file, caption] = process.argv.slice(2);
if (!phone || !file) {
  console.error('usage: node scripts/send-photo.mjs <phone> <file.jpg> ["caption"]');
  process.exit(1);
}

const bytes = await readFile(file);
const base64 = bytes.toString('base64');
const id = `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

const res = await fetch(URL_STAGING, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    entry: [{ changes: [{ value: { messages: [{
      from: phone,
      id,
      type: 'image',
      image: {
        // `id` is what production uses; it is ignored when test_base64 is
        // present AND the hook is on, so the shape stays honest either way.
        id: 'test-media-id',
        mime_type: 'image/jpeg',
        test_base64: base64,
        ...(caption ? { caption } : {}),
      },
    }] } }] }],
  }),
});
console.log(`sent ${basename(file)} (${(bytes.length / 1024 / 1024).toFixed(1)}MB → ${(base64.length / 1024 / 1024).toFixed(1)}MB b64) as ${phone} → HTTP ${res.status}`);
