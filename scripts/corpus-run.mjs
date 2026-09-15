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

const files = (await readdir(DIR)).filter((f) => f.endsWith('.jpg')).sort().slice(START, END);
console.log(`[corpus] ${files.length} photos, ${START}..${START + files.length}, gap=${GAP_MS}ms`);

let i = 0;
for (const f of files) {
  const phone = `1555200${String(START + i).padStart(4, '0')}`;
  try {
    await run('node', ['scripts/send-photo.mjs', phone, `${DIR}/${f}`], { timeout: 60000 });
  } catch (e) {
    console.log(`[corpus] SEND_FAIL ${f} ${e.message.slice(0, 80)}`);
  }
  console.log(`[corpus] sent ${f} as ${phone}`);
  i++;
  await new Promise((r) => setTimeout(r, GAP_MS)); // see the header: must exceed the SLOWEST scan
}
console.log('[corpus] done');
