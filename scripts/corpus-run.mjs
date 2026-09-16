// Sequential corpus run. One photo at a time, one fresh phone per photo, so a
// verdict can never be a cached re-scan and `wrangler tail` never has to
// interleave two scans.
//
// GAP_MS is 45s and that is not conservatism, it is the whole point. The first
// version of this script waited a fixed 9s between sends. A scan takes LONGER
// than 9s end to end (the vision call alone is 3-7s, and branch B adds a
// lookup), so the sends were sequential but the SCANS were not — several ran
// at once in one isolate, shared a CPU budget, and 40 of 103 were killed with
// `exceededCpu`. That was written up as a product bug (P5) and published to
// the test plan before an alternating control run disproved it: the photo that
// failed 5/5 under 9s pacing passed 2/2 at 60s, next to a control that passed
// 2/2.
//
// A load-shaped failure looks exactly like an image-shaped one when every run
// is equally overloaded. Keep the gap longer than the slowest scan.
import { readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const DIR = process.argv[2];
const START = Number(process.argv[3] || 0);
const END = Number(process.argv[4] || 999);
const GAP_MS = Number(process.env.CORPUS_GAP_MS || 45000);
const RETRY_MS = Number(process.env.CORPUS_RETRY_MS || 75000);
const MAX_ATTEMPTS = Number(process.env.CORPUS_MAX_ATTEMPTS || 3);
// PHONE_BASE, because these numbers were previously derived from a fixed base
// and therefore REUSED by every run. A reused number is not a new user: it
// still carries the profile, history and pending state the last run left on
// it. That is exactly how the profile matrix produced a "vegan" user with an
// inherited tree-nut allergy and a false ❌ on certified-vegan food. Default
// to the clock so each run gets its own block; pass one explicitly only to
// reproduce a specific past run.
const PHONE_BASE = Number(process.env.CORPUS_PHONE_BASE || (300000 + (Math.floor(Date.now() / 60000) % 600000)));

const files = (await readdir(DIR)).filter((f) => f.endsWith('.jpg')).sort().slice(START, END);
console.log(`[corpus] ${files.length} photos, ${START}..${START + files.length}, gap=${GAP_MS}ms, phone_base=${PHONE_BASE}`);

let i = 0;
for (const f of files) {
  // RETRY, because the failure being retried is not the product's.
  // A scan that dies partway returns HTTP 503 (the worker is torn down before
  // it replies) and writes no verdict. Those failures are transient and
  // load-shaped: across two full corpus runs, only 21 of ~38 failures repeated,
  // and photos that failed in one run passed in the other -- including one
  // scanned successfully six times the same day. Retrying is therefore
  // measuring the same photo again, not papering over a real defect.
  //
  // Without this, a third of the corpus drops out of every run and any recall
  // figure is computed on a sample the failures chose. That is the actual
  // problem being solved here.
  let attempt = 0;
  let ok = false;
  while (attempt < MAX_ATTEMPTS && !ok) {
    const phone = `1555${String((PHONE_BASE + (START + i) * 10 + attempt) % 10000000).padStart(7, '0')}`;
    try {
      const { stdout } = await run('node', ['scripts/send-photo.mjs', phone, `${DIR}/${f}`], { timeout: 90000 });
      ok = /HTTP 200/.test(stdout);
      console.log(`[corpus] ${ok ? 'ok' : 'RETRY'} ${f} attempt=${attempt + 1} as ${phone}`);
    } catch (e) {
      console.log(`[corpus] SEND_FAIL ${f} attempt=${attempt + 1} ${e.message.slice(0, 80)}`);
    }
    attempt++;
    // A fresh phone per attempt, so a retry is a genuinely new scan and can
    // never be served from the verdict cache.
    if (!ok && attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, RETRY_MS));
  }
  if (!ok) console.log(`[corpus] GAVE_UP ${f} after ${MAX_ATTEMPTS} attempts`);
  i++;
  await new Promise((r) => setTimeout(r, GAP_MS)); // see the header: must exceed the SLOWEST scan
}
console.log('[corpus] done');
