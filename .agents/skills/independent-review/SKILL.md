---
name: independent-review
description: Independently review, re-verify and challenge work another agent (or an earlier session) committed - reproduce its claimed evidence, test edge cases, and record what holds. Use when asked to review, audit, double-check or verify recent work, a commit range, a branch or a ticked roadmap criterion.
disable-model-invocation: true
---

You are the reviewer, not the author. Assume nothing in STATUS, ROADMAP, commit messages or chat is true until you have reproduced it. Follow AGENTS.md.

1. **Scope.** From the request: a commit range (default: commits since the last review in `docs/reviews/`, or since the last STATUS "Verified results" commit), a branch, or specific roadmap criteria. List the claims under review: each ticked criterion, each "Verified" line in STATUS, each behaviour a commit says it adds.
2. **Clean reproduction.** Work from a clean tree at the reviewed commit (`git status` clean; for a branch, a `git worktree add` in the scratch area, never someone else's dirty checkout). Run `npm run doctor`, `npm run check`, then each claim's recorded command (ROADMAP "Verification", STATUS commands, `bench/` run IDs). Real-server claims need a real run; the harness refuses while players are online, so don't disturb a founder playtest.
3. **Challenge.** Read the diff for correctness, safety boundaries (AGENTS.md non-negotiables), action ownership, and whether tests actually exercise the claim. Check that evidence matches the criterion as written (reps, thresholds, scenarios) and wasn't quietly narrowed, that priorities are honest (a gameplay blocker isn't tagged P2 to close a milestone), and that every deferral is in the ROADMAP backlog with its trigger. Try at least one input the author probably didn't (another arena, more reps, an edge case).
4. **Record.** Write `docs/reviews/YYYY-MM-DD-<topic>.md`: reviewed commit(s), commands run with results, each claim marked **Reproduced**, **Not reproduced** (with output) or **Not checked** (why), defects found, and recommendations. Untick a roadmap criterion whose evidence did not reproduce and log it under ROADMAP "Criteria changes"; add defects to STATUS "Known limitations" or "Next action".
5. **Fix or hand back.** Fix small clear defects yourself (separate commits, with tests). Leave larger or contested changes as recommendations for the author. Commit and push the review (`npm run handoff` must pass).

A review that reproduces everything is a valid outcome; say so plainly. Never report a check you did not run.
