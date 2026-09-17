// picker-matrix.mjs — exploratory sweep BEYOND docs/TEST_PLAN_SCAN.md.
//
// One question, asked for every armed picker in the app:
//   when a message arrives that is NOT an answer to the question on screen,
//   is it handled, or is it silently eaten?
//
// B48, B31, B27 and B44 all came out of this family, so it gets a matrix
// rather than spot checks. Each combo runs on its OWN phone so no state
// leaks between them. STAGING ONLY.
import { setTimeout as sleep } from 'node:timers/promises';
const URL = 'https://asksamta-ingredient-staging.greenbitenyc.workers.dev/';

async function send(phone, payload, tap = false) {
  const id = `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const message = tap
    ? { from: phone, id, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: payload, title: payload } } }
    : { from: phone, id, type: 'text', text: { body: payload } };
  await fetch(URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] }),
  });
}

// Each setup leaves a DIFFERENT picker/confirmation armed.
const SETUPS = {
  diet_pick:          [['I am vegetarian', 0], ['my profile', 9], ['profile_change_diet', 8, true]],
  allergy_ask:        [['I am vegan', 0]],
  category_ask:       [['I am vegetarian', 9], ['Ingredients: wheat flour, sugar, salt', 20]],
  variance_ask:       [['I am Jain', 9], ['Ingredients: potato starch, sugar, salt', 20]],
  delete_confirm:     [['I am vegan', 9], ['delete me', 9]],
  reset_confirm:      [['I am vegan', 9], ['reset my profile', 9]],
  rule_clear_confirm: [['I am vegan', 9], ['I am allergic to peanuts and sesame', 11], ['clear all my allergies', 9]],
  diet_switch:        [['I am vegan', 9], ['I am vegetarian', 10]],
  city_ask:           [['I am vegan', 9], ['when is sunset', 10]],
};

// Probes that are NOT answers to any of the above. Both are safety-relevant:
// losing either is a real failure, not a cosmetic one.
const PROBES = {
  scan:    'Ingredients: wheat flour, peanuts, sugar',
  allergy: 'I am allergic to sesame',
};

const base = Number(process.argv[2] || 19999930001);
let n = 0;
const jobs = [];
for (const [setupName, steps] of Object.entries(SETUPS)) {
  for (const [probeName, probeText] of Object.entries(PROBES)) {
    const phone = String(base + n++);
    jobs.push({ setupName, probeName, phone, steps, probeText });
  }
}
console.log(JSON.stringify(jobs.map(j => ({ combo: `${j.setupName} + ${j.probeName}`, phone: j.phone })), null, 1));

await Promise.all(jobs.map(async (j) => {
  for (const [payload, wait, tap] of j.steps) {
    await send(j.phone, payload, !!tap);
    await sleep(wait * 1000);
  }
  await send(j.phone, j.probeText);      // the probe
  await sleep(24000);
  await send(j.phone, 'my profile');      // did the allergy probe land?
  await sleep(12000);
}));
console.log('done');
