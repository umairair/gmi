# Cold-start resume review (2026-11-26)

**Reviewed:** commit d8685e8 (agent-independence restructure). **Reviewer:** a fresh agent with no conversation history, given only the repo path and the founder's phrase "Continue the current mission", told to ignore `CLAUDE.md` and `.claude/` (simulating a non-Claude agent) and to stay read-only. Limitation: the reviewer was a Claude model; no other provider's agent was used.

## Commands run by the reviewer
`npm run resume -- --no-fetch`, `npm run roadmap`, `npm run doctor` (exit 0), `git status/log/show`. Not run: `npm run check`, harnesses (read-only; server in use).

## Result
- **Reproduced:** path README → AGENTS.md → `npm run resume` → next-mission skill → VISION/TASTE/ROADMAP; found A1 (10/17, 7 open) and a sound first action; knew the verification and handoff steps.
- **Defect (high):** STATUS was one work unit stale before this restructure: commits 2af44c8 (sprint/swim-pose fix) and 97fd768 (cliff dives, 3 new scenarios) were absent from STATUS; "Verified results" predated them without saying so. Fixed in STATUS; `npm run resume` now flags a STATUS older than code commits, and `npm run handoff` fails when STATUS is stale across 3+ code commits (backtest at c9a0ecb: 5 commits, would have failed).
- **Defect:** the ticked A1 criterion "other players see it sprint and swim" has no committed `bench/` run (evidence only in a commit message; ROADMAP and the commit disagree on run counts). Recorded in STATUS; the next saved `follow_swim` run supplies it.
- **Defect:** TASTE lost the heading "Proposed taste choices awaiting founder review (not approved)". Restored.

## Findings and dispositions
| # | Finding | Disposition |
|---|---|---|
| 1-2 | STATUS stale (dive work, verified-results commit, scenario count) | Fixed (STATUS) + guard (resume/handoff) |
| 3 | Swim-pose criterion lacks committed evidence | Recorded; rerun in STATUS next action 1 |
| 4, 20 | "No decisions needed" vs founder playtest; what to do when the top action needs the founder | AGENTS step 4: ask early, continue with what you can do alone; STATUS "Founder input wanted" |
| 5 | Playtest script missed swim pose and cliff | Fixed (STATUS steps 4-5) |
| 6 | TASTE orphaned "(not approved)" | Fixed |
| 7 | Server ownership unclear | `resume` lists players online; AGENTS "Recovering interrupted work" says when a running server may be used |
| 8 | ACTIONS absent vs none | `resume` prints "ACTIONS: none" |
| 9 | `--no-fetch` sync state unlabeled | Labeled "(not fetched)" |
| 10 | Two reading lists | next-mission now defers to AGENTS steps 1-2 |
| 11 | "Cheap" undefined | Harness wall-time estimates in DEVELOPMENT |
| 12 | Time-box not evaluable | STATUS records the last newly ticked criterion and sessions since |
| 13 | No evidence home for cold-start test; `docs/reviews/` missing | This file; AGENTS says the first review creates the directory |
| 14 | Stop guard vs failed push | AGENTS: record, commit locally, report, stop; unpushed commits are the signal |
| 15 | Handoff checks only git | Also roadmap check and STATUS staleness |
| 16 | `disable-model-invocation` is Claude-only | AGENTS: workflows run only when asked, for every agent |
| 17 | Provider wording in TASTE/VISION | Made provider-neutral; DEVELOPMENT keeps Claude details in its agent section |
| 18 | Stale CLAUDE.md text in the reviewer's context | Not a repo defect: the reviewer inherited the parent session's start-up context; new sessions load the new file |
| 19 | `.research/` undocumented | Documented in DEVELOPMENT |
