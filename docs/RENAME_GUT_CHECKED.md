# Rename checklist: Ask Samta → Gut Checked

Written 2026-12-28. Sections 2–4 are done, plus the `wrangler.toml` and script edits in section 5, on branch `feature/rename-gut-checked`. No worker has been deployed under the new name. The domain, email and `www.isitjain.us` link are unchanged.

Slug used below: `gut-checked` for GitHub, `gutchecked` for Cloudflare workers.
The production worker was renamed to `gutchecked` in the dashboard on 2026-12-29, keeping its secrets.

## 0. Decide first

- [ ] Bot's own name: "Gut Checked", or keep a persona name? ("Hi, I'm Gut Checked" reads oddly.)
- [ ] New name only, or also move away from the Jain-focused story on the website and in docs?
- [ ] Domain. `gutchecked.com` is already registered; confirm whether it is yours. `gutchecked.app` showed no DNS records, which does not prove it is free.
- [ ] Does the `www.isitjain.us` link under verdicts change?
- [ ] Contact email to replace `hello@asksamta.com`.

## 1. Start early (waiting time or outside approval)

- [ ] Buy the domain and add it to Cloudflare.
- [ ] Set up email on the new domain; forward `hello@asksamta.com` to it.
- [ ] Meta: request the new WhatsApp display name (needs review).
- [ ] Meta: check the approved templates (`scan_action_*` and any reminder templates) for "Samta" in their text. A changed template needs re-approval.

## 2. Code (on a branch, nothing merged yet)

Bot wording:
- [ ] `src/onboarding.js`: welcome opening and "About" text.
- [ ] `src/rebuild-food.js`: two "Hi, I'm Samta" greetings.
- [ ] `src/prompts.js`: persona ("You are Samta", "an AI assistant named Samta").
- [ ] `src/commands.js`: add "who is gut checked" / "what is gut checked" and the "Hi Gut Checked" greeting. Keep the "Samta" forms so old links and habits still work.
- [ ] `src/select-route.js`: "Send Samta any message…".
- [ ] Tests that expect the old wording: `tests/commands-greeting.test.js`, `tests/onboarding-footer.test.js`, `tests/rebuild-food.test.js`. Then `npm test`.

Identifiers and comments:
- [ ] `User-Agent` strings: `AskSamtaIngredientBot` (`src/off-lookup.js`, `src/swap-discovery.js`, `scripts/try-swap.mjs`), `SamtaAgent` (`src/resolveLocation.js`, `src/reverseGeocode.js`).
- [ ] `package.json` and `package-lock.json`: `"name": "samta"`.
- [ ] `.claudeignore`: `git-sync-samta.ps1`.
- [ ] Comments: `worker.js`, `src/prompts.js`, `tests/unit.test.js`, `vitest.config.js` (mentions the folder name), `scripts/scan-logs.js`.

## 3. Website (`mockup/`)

- [x] The site is a Cloudflare Pages project named `samta`, deployed from this repo (its check runs on pull requests). Merging to `main` likely publishes the new website too; check after the repo rename that Pages is still connected. Renaming the Pages project means creating a new one (optional).
- [ ] `index.html`: title, logo, hero, buttons, footer, share link, `samta-meaning` CSS class.
- [ ] `index.html`: rewrite the "समता, equanimity" section and the dedication around it. Find-and-replace will not work here.
- [ ] `index.html`, `terms.html`: pre-filled `Hi%20Samta!` WhatsApp links.
- [ ] `privacy.html`, `terms.html`: product name, legal name "Ask Samta", canonical URLs, domain, email.
- [ ] Redirect `asksamta.com` to the new domain. Keep the old domain registered.

## 4. Docs

- [ ] `README.md`, `ARCHITECTURE.md`, `PRODUCT.md`, `MEMORY.md`, `PRD-select-form.md`.
- [ ] `CLAUDE.md` and `STAGING_SETUP.md`: old `greenbite-staging` names and URLs.
- [ ] `docs/`: update living documents. Leave dated specs and handoffs as historical record.

## 5. Cloudflare: staging first

Changing `name` in `wrangler.toml` creates a **new** worker. KV data carries over because namespaces are bound by ID.

- [ ] `wrangler.toml`: `name = "gutchecked"` and `"gutchecked-staging"`; both `SELECT_FORM_ORIGIN` values.
- [ ] Staging URL in `scripts/picker-matrix.mjs`, `run-scenarios.mjs`, `send-msg.mjs`, `send-photo.mjs`.
- [x] Deploy staging (done 2026-12-29).
- [ ] Set its secrets by hand: `ANTHROPIC_KEY BRAVE_API_KEY FATSECRET_CLIENT_ID FATSECRET_CLIENT_SECRET GOOGLE_PLACES_KEY PHONE_NUMBER_ID SUPABASE_KEY SUPABASE_URL USDA_API_KEY VERIFY_TOKEN WHATSAPP_TOKEN`.
- [ ] Point the staging Meta app's webhook at the new URL and test a message, a photo and a selection link.

The account subdomain `greenbitenyc.workers.dev` is shared by the whole Cloudflare account. Changing it is optional and separate.

## 6. Production cutover

Pushing to `main` deploys to production automatically (`.github/workflows/deploy.yml`), so merging **is** the cutover. The workflow also sets the production secrets it lists.

- [ ] Before merging, compare `npx wrangler secret list` with the secrets in `deploy.yml`; add any that are missing.
      Known gap: the current production worker also has `APP_SECRET`, `FATSECRET_CLIENT_ID`, `FATSECRET_CLIENT_SECRET` and `USDA_API_KEY`, which `deploy.yml` does not set. Without `APP_SECRET` the new worker skips webhook signature checks.
- [ ] Merge, and confirm the new worker deployed.
- [ ] Right away, turn off the old worker's schedule. Both workers running it can send the same reminders twice.
- [ ] Point the production Meta webhook at the new URL.
- [ ] Send a real message and a photo; watch `npx wrangler tail`.
- [ ] Delete the old workers once traffic has moved. Selection links already sent stop working then.

## 7. Git and GitHub

- [x] Rename the repo to `gut-checked` (Settings → General). GitHub redirects the old address.
- [x] Update the local remote:
      `git remote set-url origin https://github.com/shah434/gut-checked.git`
- [x] Update the repo description.
- [ ] Leave old commits and branch names; do not rewrite history.
- [ ] Optional: rename the local `Samta Agent` / `ask-samta-ingredients` folders. This breaks existing worktrees (`git worktree repair` afterwards) and detaches Claude's saved memory for the project.

## 8. Other accounts

- [ ] WhatsApp profile photo, about text and description.
- [ ] Google Drive folder and tech sheet.
- [ ] Helper Google account, Supabase project names, Anthropic / Brave / Google Places key labels (cosmetic).

## 9. Done when

- [ ] `git grep -i -E 'samta|greenbite'` shows only the intentional leftovers (old-name greetings, historical docs, the account subdomain).
- [ ] `npm test` passes.
- [ ] A new number gets a welcome with the new name.

Dashboards for Meta, Cloudflare and Supabase were not inspected when this was written.
