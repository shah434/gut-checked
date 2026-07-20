# Handoff — Anish, pivot planning review

> Subject: Pivot planning done — need your review + one local update

Hey Anish — spent a long session working through the pivot with Claude.
Short version: Samta is moving from a Jain-only assistant to a broader
ingredient-safety checker for Indian diaspora (US/UK/Canada), 20s–40s,
still on WhatsApp. Everything Jain-specific stays working — nothing you
built gets thrown away.

## What actually changed

Three planning docs got created, all on a branch called
`chore/pivot-cleanup`, in
[PR #22](https://github.com/shah434/ask-samta-ingredients/pull/22):

1. **`docs/BUSINESS_PLAN.md`** — the why: who we're targeting, which
   diets/allergies we support and in what order (vegetarian →
   Jain/NONG/halal → allergies → lifestyle stuff), how the
   profile-learning works, growth/activation ideas, costs, risks.
2. **`docs/PRD.md`** — the actual build spec. Every requirement has an ID
   (`P1-01`, `P1-02`, etc.) and a testable acceptance criteria. This is
   what we'd build from.
3. **`docs/ARCHITECTURE_AUDIT.md`** — what's already in the codebase
   that's reusable (turns out `strictness.js` is basically a prototype of
   the new "watchlist" engine — good news, less to build from scratch),
   what's dead code, and a map of every new piece to the file it'll live
   in.

Also in that same PR: cleaned up some genuinely dead stuff (Windows Task
Scheduler scripts, the stale `CONTEXT.md`) and fixed a few places where
CLAUDE.md/README had drifted from what the code actually does.

## One important design call worth knowing before you read the PRD

We debated pure "learn everything silently from scans" vs. just asking
upfront, and landed on a hybrid — let the first scan happen with zero
questions (so the bot proves itself immediately), then right after that
first answer, ask ONE question: "what's your diet?" via a quick tap-list.
Everything after that (allergies, family-specific exceptions like "I eat
potatoes even though I'm Jain") gets learned progressively from taps, not
typing — we assumed people mostly just send photos, not type messages, so
basically nothing depends on someone typing a sentence.

## What you need to do on your end

```bash
cd <your local clone>
git fetch origin
git checkout chore/pivot-cleanup
git pull
```

That branch has all three docs plus the cleanup commits. Nothing in
`worker.js` or `src/` actually changed yet — this whole branch is docs +
dead-file deletion, no runtime behavior changes. `npm test` should still
pass 257/257 exactly like before.

## What I need from you

1. **Review [PR #22](https://github.com/shah434/ask-samta-ingredients/pull/22)**
   on GitHub — read it as a diff, or check out the branch and read the
   files directly, whichever's easier for you.
2. **Read `docs/BUSINESS_PLAN.md` and `docs/ARCHITECTURE_AUDIT.md`**
   specifically — you know this codebase better than anyone, so the
   audit doc especially needs your gut-check: does the "what's reusable
   vs. dead" read match what you remember building?
3. **Flag anything in the PRD's §6 "Open Questions"** — there are a few
   decisions in there (like how we source test images for the AI model
   comparison, and the exact wording scheme for tracking referral links)
   that are genuinely unresolved and could use your input.

No rush on any of it — nothing merges until you've had a look. Ping me /
Parth with anything that looks wrong.
