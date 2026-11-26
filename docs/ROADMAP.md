# Product roadmap and definition of done

The single answer to "how close are we to a finished product?". Three release gates, each broken
into milestones with acceptance criteria. `npm run roadmap` prints the readiness snapshot computed
from this file (the SessionStart hook shows it); `npm run check` fails if the file is malformed.

## How to read and maintain this file

**Status vocabulary** (exactly one per milestone):
| Status | Meaning |
|---|---|
| Not started | No work toward the criteria. |
| In progress | Work exists; at least one criterion is unmet or unverified. Code that exists but has not passed its verification counts here, never as done. |
| Blocked | Cannot progress without an external input (founder decision, approval, account, money). The blocker is named. |
| Verified | Every objective criterion passes with recorded evidence; one or more founder/playtest criteria still pending. |
| Done | Every criterion, objective and subjective, is met with evidence linked below. |

**Criteria** are checkboxes. Tags: `(auto)` = machine-checkable (harness, test, metric); `(founder)` =
founder playtest judgement; `(testers)` = consenting external playtesters; `(review)` = documented
review (security, legal, licence). A box is ticked only when the evidence line names the command,
run ID or document that shows it. Implemented-but-unrun is unticked.

**Rules that keep this honest and finite**
1. No completion percentages. Progress is reported as counts of met criteria and milestone statuses, computed by `npm run roadmap`.
2. Quality bars only rise silently. Lowering, removing or deferring a criterion requires a "Criteria changes" entry below with the evidence and, for anything subjective or gate-level, founder approval recorded in `docs/TASTE.md`.
3. One active milestone at a time (others may receive small fixes). The active one is marked **Active** in the snapshot and is the one `docs/STATUS.md` "Next action" serves.
4. New work must trace to an unmet criterion here. Ideas that don't go to the Parking lot; promoting one into a milestone needs a criteria-changes entry saying which gate requires it.
5. Time-box: if an active milestone has had three working sessions without a newly ticked criterion, stop and reassess (re-scope, split, or escalate) in STATUS before continuing.
6. A gate is passed only when all its milestones are Done and its gate exit criteria are met. No gate is declared passed in chat; it is declared here with evidence.
7. Update this file whenever a criterion's evidence changes, at the end of every milestone-level work unit, and commit+push it with the work.

**Order.** Gates are sequential for shipping, not for research: C1 (competitive landscape) runs
during Alpha because it sets the bar. Within a gate, follow dependencies; otherwise pick the
milestone that unblocks founder playtesting soonest.

Active milestone: A1

<!-- roadmap:milestones -->

## Gate A — Playable Alpha
A genuinely enjoyable, human-like AI player in a local private world: cooperative survival,
natural movement, communication, independent initiative, basic persistence. Founder-facing;
terminal setup is acceptable.

**Gate A exit criteria**
- [ ] All A milestones Done. (auto)
- [ ] Founder plays a 2-hour survival session from a fresh world with the agent and rates it "I would choose to play with this again" with no blocking complaint open. (founder)
- [ ] The same session runs with no crash, no uncontrolled action, and no manual restart; logs archived. (auto)

### A0 — Foundation, harness and continuity
- **Status:** In progress
- **Objective:** A reproducible environment in which every later behaviour can be tested in a real server, with results stored and any session able to resume from the repo.
- **Acceptance criteria:**
  - [x] Pinned toolchain and dependency lockfiles; `npm run doctor` verifies them. (auto)
  - [x] Disposable loopback-only vanilla server with RCON, setup/start/stop/reset scripts; never touches real saves. (auto)
  - [x] `npm run check` covers TypeScript types, TS tests, Rust fmt/clippy/tests. (auto)
  - [x] In-world smoke scenario (join, greet, come, follow, stop) with JSON artifacts. (auto)
  - [x] Movement scenario harness comparing implementations with committed summaries. (auto)
  - [x] Continuity: SessionStart/Stop hooks, STATUS handoff, commit-and-push rule, this roadmap. (auto)
  - [ ] Agent independence: canonical provider-neutral `AGENTS.md`, portable workflows in `.agents/skills/`, `npm run resume` / `npm run handoff` usable by any agent; Claude Code keeps its hooks and skills through a thin adapter; a cold-start agent given only the repo and "Continue the current mission" finds the active milestone and next action. (auto)
  - [x] Fresh clone reproduces: a clean clone passes `npm run setup && npm run check` with no machine-specific edits. (auto)
  - [ ] General scenario harness for non-movement behaviour: controlled inventory, mobs, time of day, hunger, pass/fail predicates, same artifact format. (auto)
  - [ ] Smoke passes 5 consecutive runs (current known flake: spreadplayers separation). (auto)
- **Verification:** `npm run doctor && npm run check && npm run smoke`; `npm run movement -- --reps 2`.
- **Quality bar (subjective):** n/a.
- **Dependencies:** none.
- **Evidence:** STATUS "Verified results" 2026-11-26 (check clean, smoke passing, movement run `bench/movement/2026-11-26T10-43-05-116Z-full4.json`). Fresh clone: 2026-11-26, `git clone` of `origin` at d8685e8 into an empty directory, `env -i` with only Node and Java on PATH (no Rust, no Homebrew), `npm run setup && npm run check` exit 0 (19/19 TS tests, cargo fmt/clippy/test clean; EULA and server config correctly left to the founder).
- **Known limitations:** harness is movement-only; one smoke flake; no CI (local runs only); fresh-clone run was on the same Mac (Linux and a second machine untested); non-Claude agents not exercised firsthand (none installed, by founder instruction).

### A1 — Human-like locomotion
- **Status:** In progress
- **Objective:** Travel, come-here, follow and swimming that read as an experienced player: fast where safe, careful where not, natural camera, never stuck, reckless or drowned.
- **Acceptance criteria:**
  - [x] Sprint-jumps on open flat ground (>= 70% of travel ticks on `flat`). (auto)
  - [x] Faster than stock Pathfinder on every travel scenario it completes. (auto)
  - [x] Obeys vanilla hunger (food <= 6: no sprint) and loses no health across the suite. (auto)
  - [x] Unreachable goal: gives up within 10 s and says so in chat. (auto)
  - [ ] Head direction follows travel (head-vs-travel p50 <= 5 deg in all travel scenarios; at 5 reps `natural` is 5.1, 2-rep runs had looked like 4.5). (auto)
  - [x] Controller tick cost p95 <= 10 ms of the 50 ms tick. (auto)
  - [x] Every movement scenario passes 5/5 repetitions. (auto)
  - [x] Follow gap p95 <= 6 blocks and 0 lag-stop ticks in both field and forest. (auto)
  - [ ] Route planning p95 <= 100 ms for 30-120 block natural routes (current per-run max 76-121 ms on `natural_long`; p95 over plans not yet reported by the harness). (auto)
  - [x] Swimming: follows a diving player underwater by sprint-swimming, keeps up whenever not breathing (gap p95 < 7 outside breath trips), surfaces for air on its own and never drowns (`follow_swim` 5/5). (auto)
  - [x] Breath reflex works with or without a task and uses the cheapest air source by swim time (sealed pocket over a farther surface): `breath_pocket` 5/5, no drowning damage in any water scenario. (auto)
  - [x] Other players see it sprint and swim: sprint flag and swimming pose observed from another client during `follow_swim` match the ticks it sprint-swims. (auto)
  - [ ] Dives off cliffs into water when that is the fastest safe way (`cliff_dive`, `follow_dive` 5/5, 0 hp) and never into water too shallow for the fall (`cliff_shallow` 5/5 takes the stairs). (auto)
  - [ ] Founder: swimming after a teammate looks like a player using the swim mechanic, and breath management looks intelligent. (founder)
  - [ ] Underground and interior navigation arenas pass: 1x2 tunnels, staircases down, doors, ladders, cave floors. (auto)
  - [ ] Human reference runs recorded on >= 3 arenas (incl. a swim); our time within 15% of the human and camera yaw p95 within the human's range. (auto, needs founder recording)
  - [ ] Founder playtest: running, turning and following read as a player who knows the game, distance comfortable. (founder)
- **Verification:** `npm run movement -- --impl ours --reps 5 --save-summary` (and `--impl baseline --reps 2`); `npm run record-human`; founder playtest script in STATUS.
- **Quality bar (subjective):** no robotic stop-and-go, no snapping camera, no crowding, never looks lost; imperfect is fine, frustrating is not.
- **Dependencies:** A0.
- **Evidence:** `docs/benchmarks/movement.md` 2026-11-26 evening: run `bench/movement/2026-11-26T16-04-51-942Z-swim5.json` at e5ce15b, ours 100/100 (20 scenarios x 5); stock `...16-35-13-747Z-base2.json` 28/40 (drowns in `breath_pocket`). Follow forest gap p95 4.2-4.6, field 4.5-5.9, lag-stop 0 in all 10 reps; follow_swim free-gap p95 5.2-5.7, under with the tester 85-88%, min oxygen 5; breath_pocket min oxygen 4 at the pocket. Founder notes 2026-11-26 (TASTE): "it worked great" overall; swimming playtest: "its an improvment" but no visible swim pose (fixed: mineflayer never told the server it sprinted; another client now sees pose 3 for 208-223 submerged ticks per run, 4 runs) and it should dive off cliffs into deep water (cliff arena scenarios). `docs/research/locomotion.md` for causes and upstream defects.
- **Known limitations:** prismarine-physics needed collision and swimming patches; swim-pose 0.6 hitbox not modelled; level sprint-swim ~3.9 b/s vs wiki ~5.6 (unresolved); bubble-column breathing untested in-world; `natural` hillside is bimodal (8-15 s by route); scripted tester, not a human, in follow tests.

### A2 — Attention, gaze and idle presence
- **Status:** Not started
- **Objective:** The agent physically attends like a player: looks at whoever talks to it, at nearby threats and interesting events, idles naturally near teammates without jitter or staring.
- **Acceptance criteria:**
  - [ ] Turns to face a chatting nearby player within 0.5 s (server-visible yaw). (auto)
  - [ ] Looks toward a hostile mob entering 12 blocks within 0.5 s. (auto)
  - [ ] Idle near a player for 60 s: no per-tick jitter (yaw change p95 <= 1 deg/tick when nothing changes), gaze shifts tied to logged causes. (auto)
  - [ ] Never looks at entities it could not perceive (occluded/out of range per legitimate perception). (auto)
  - [ ] Founder: idle and attention read as present, not creepy or robotic. (founder)
- **Verification:** new attention scenarios in the general harness (A0).
- **Quality bar (subjective):** attention should explain itself; random looks are a failure.
- **Dependencies:** A0 general harness, A1 camera.
- **Evidence:** partial groundwork only: camera spring and `attend()` in `adapter/src/locomotion/controller.ts`; faces player on arrival.
- **Known limitations:** —

### A3 — Survival reflexes
- **Status:** Not started
- **Objective:** Stays alive under normal survival rules without waiting for a language model: eats, avoids hazards, fights or flees mobs, handles night, respawns and recovers.
- **Acceptance criteria:**
  - [ ] Eats from inventory when food <= 14 and not in combat; never starves with food available. (auto)
  - [ ] Zombie/skeleton/spider/creeper encounters: survives >= 90% of 20 scripted encounters with starting iron sword and armour; backs off from creepers. (auto)
  - [ ] No deaths from lava, falls or drowning across all navigation and survival scenarios. (auto)
  - [ ] On death: respawns, tells the team briefly, resumes or abandons its task sensibly. (auto)
  - [ ] Reflex reaction (damage -> response) p95 <= 150 ms, independent of model availability. (auto)
  - [ ] Never attacks a teammate, including friendly-fire during melee. (auto)
  - [ ] Founder: combat and danger handling feel competent, not suicidal or cowardly. (founder)
- **Verification:** survival scenarios in the general harness; reaction-time metric from traces.
- **Quality bar (subjective):** self-preservation reads as experience, not panic.
- **Dependencies:** A0 general harness, A4 arbiter.
- **Evidence:** groundwork only: hunger-aware sprinting, death cancels movement (commit 3c253f7); breath/drowning reflex (`breath.ts`, A1 evidence).
- **Known limitations:** —

### A4 — Action arbiter and task lifecycle
- **Status:** In progress
- **Objective:** One authoritative owner of controls per tick; tasks can be started, interrupted by reflexes, resumed, cancelled and timed out cleanly.
- **Acceptance criteria:**
  - [x] Locomotion is the single writer of movement keys and camera. (auto)
  - [ ] Typed task/skill interface with priorities, control leases and cancellation tokens covering movement, combat, eating, mining, building. (auto)
  - [ ] Reflex interrupts a task and the task resumes from where it was in >= 95% of 20 runs. (auto)
  - [ ] `stop` releases all controls within 1 tick in every state; disconnect leaves neutral controls. (auto)
  - [ ] Stale or superseded commands are rejected (generation counter), tested. (auto)
- **Verification:** unit tests + interruption scenarios.
- **Quality bar (subjective):** no visible fighting between behaviours (stutter, flip-flop).
- **Dependencies:** A1.
- **Evidence:** `adapter/src/locomotion/controller.ts` single owner of keys/camera; follow/come/goto/stop routed through it.
- **Known limitations:** only movement goals exist; no general task model.

### A5 — Natural-language chat and roles
- **Status:** Not started
- **Objective:** Minecraft chat is a first-class interface: understands ordinary requests, replies briefly and in character, switches roles (companion, bodyguard, rival, independent) by conversation, and is clearly disclosed as AI.
- **Acceptance criteria:**
  - [ ] Provider-agnostic model gateway with a deterministic offline fallback; API key from env/keychain, never logged. (auto)
  - [ ] Language output maps only to validated skills with typed arguments; no code execution from chat, model or world content (adversarial test set of >= 30 injection attempts all refused). (auto)
  - [ ] Intent accuracy >= 90% on a held-out set of >= 100 realistic chat lines (paraphrases, typos, multi-step). (auto)
  - [ ] Chat request -> first visible action p50 <= 1.5 s, p95 <= 3 s with the chosen provider; reflexes never wait on it. (auto)
  - [ ] Model outage: keeps playing safely, tells the player once, recovers when the provider returns. (auto)
  - [ ] Role change by natural language persists until changed, and alters behaviour observably (e.g. bodyguard positioning). (auto)
  - [ ] Disclosure: identifies as AI when asked and in its join message; never claims to be human. (auto)
  - [ ] Runtime budget cap per session enforced; founder-approved provider and budget recorded. (review)
  - [ ] Founder: conversation is brief, useful and not performative; no endless narration. (founder)
- **Verification:** intent and injection test sets in repo; latency from logs; outage scenario.
- **Quality bar (subjective):** talks like a teammate in game chat, not an assistant.
- **Dependencies:** A4. Founder approval of provider/budget (external).
- **Evidence:** only a keyword parser (`adapter/src/commands.ts`), 5 intents.
- **Known limitations:** —

### A6 — Core gameplay skills
- **Status:** Not started
- **Objective:** Does real survival work under normal rules: gather wood/stone/ore, craft and upgrade tools, mine safely, manage inventory, use chests, place and break blocks, build simple shelters, share items.
- **Acceptance criteria:**
  - [ ] From an empty inventory in a forest start: wooden -> stone -> iron pickaxe in <= 20 min game time in >= 4/5 seeds. (auto)
  - [ ] Mines a requested amount of a visible/known resource without cheating (no x-ray; only perceived blocks). (auto)
  - [ ] Gives requested items to a player ("give me 10 cobble") and deposits/withdraws from a named chest. (auto)
  - [ ] Builds a simple enclosed shelter before night when asked or when needed. (auto)
  - [ ] Underwater work with breath planning: carries and places a door to make an air pocket, drinks water breathing / wears a turtle helmet when a task needs long dives (uses the `breath` policy API). (auto)
  - [ ] Never breaks blocks it did not place or was not asked to, near a player's builds (protected-region test). (auto)
  - [ ] Founder: work looks purposeful and efficient, like a competent player. (founder)
- **Verification:** skill scenarios in the general harness across seeds.
- **Quality bar (subjective):** no thrashing between targets, no wasteful digging, tidy inventory.
- **Dependencies:** A1 (underground navigation), A4.
- **Evidence:** none.
- **Known limitations:** —

### A7 — Cooperative play
- **Status:** Not started
- **Objective:** The representative moments in `docs/VISION.md` work end to end: "let's mine", "protect me until we get back", shared gathering, a fair race.
- **Acceptance criteria:**
  - [ ] "Let's mine": brings tools, picks complementary work, never blocks the player's tunnel, returns after a threat. (auto, scenario)
  - [ ] "Protect me": keeps 2-5 blocks, engages threats to the player within 1 s, resumes the trip. (auto, scenario)
  - [ ] Race rules: identical constraints, no privileged knowledge; logs prove it. (auto)
  - [ ] Founder plays each of the three scenarios and rates it better than playing alone. (founder)
- **Verification:** scripted cooperative scenarios plus founder sessions.
- **Quality bar (subjective):** feels like a teammate who anticipates, not a servant awaiting orders.
- **Dependencies:** A2, A3, A5, A6.
- **Evidence:** none.
- **Known limitations:** —

### A8 — Independent initiative
- **Status:** Not started
- **Objective:** With no request, it keeps itself fed and equipped and does something useful aligned with its commitments, without narrating its life.
- **Acceptance criteria:**
  - [ ] 30-minute unattended run: ends with more resources/better gear than it started, alive, with every goal choice logged with a reason. (auto)
  - [ ] Interrupts its own goal when a teammate asks for help and returns to it later. (auto)
  - [ ] Unprompted chat <= 1 message per 5 minutes unless something notable happens. (auto)
  - [ ] Founder: its own activity looks sensible and makes the world feel shared. (founder)
- **Verification:** long unattended scenario with goal log.
- **Quality bar (subjective):** initiative is useful and legible, never annoying.
- **Dependencies:** A3, A5, A6.
- **Evidence:** none.
- **Known limitations:** —

### A9 — Basic persistence
- **Status:** Not started
- **Objective:** Remembers bases, players, shared projects and relevant history across restarts, without inventing events.
- **Acceptance criteria:**
  - [ ] After a restart, recalls named locations, the player's base and an unfinished shared task. (auto)
  - [ ] Memory questions on a scripted history: >= 90% correct, 0 fabricated events on a probe set. (auto)
  - [ ] Memory stored locally, per world, inspectable and deletable by the user. (auto)
- **Verification:** restart scenario and memory probe set.
- **Quality bar (subjective):** remembering should feel natural, not like reciting a database.
- **Dependencies:** A5.
- **Evidence:** none.
- **Known limitations:** —

### A10 — Alpha stability and founder acceptance
- **Status:** Not started
- **Objective:** Everything above holds together in long real sessions.
- **Acceptance criteria:**
  - [ ] 4-hour soak with scripted activity: no crash, RSS growth < 20%, event-loop p99 < 20 ms. (auto)
  - [ ] Reconnects automatically after a server restart and resumes. (auto)
  - [ ] All known uncontrolled-action defects closed. (auto)
  - [ ] Founder 2-hour session (Gate A exit) passes. (founder)
- **Verification:** soak script; founder session notes in TASTE.
- **Quality bar (subjective):** n/a beyond gate exit.
- **Dependencies:** A1-A9.
- **Evidence:** none.
- **Known limitations:** —

## Gate B — Public Release v1.0
A polished, reliable, secure, accessible product that ordinary users install and use without
technical expertise. Requires Gate A.

**Gate B exit criteria**
- [ ] All B milestones Done. (auto)
- [ ] >= 8 of 10 non-technical consenting testers install, connect and play within 15 minutes unaided. (testers)
- [ ] Founder approves release, licence and distribution (irreversible; founder decision). (founder)

### B1 — Accounts, worlds and server compatibility
- **Status:** Not started
- **Objective:** Joins the user's own single-player-opened-to-LAN world and authorized multiplayer servers with a legitimately authenticated, disclosed account.
- **Acceptance criteria:**
  - [ ] Supported Microsoft account flow for the agent's own account; tokens in OS keychain; no impersonation of the user. (review)
  - [ ] Joins Open-to-LAN worlds and vanilla/Paper servers in online mode; respects whitelists, rules and kicks. (auto)
  - [ ] Written version-support policy; supported versions pass the full scenario suite. (auto)
- **Verification:** compatibility matrix run; auth review.
- **Quality bar (subjective):** joining feels like inviting a friend.
- **Dependencies:** Gate A.
- **Evidence:** none (offline mode, loopback server only).
- **Known limitations:** —

### B2 — Installer and onboarding
- **Status:** Not started
- **Objective:** Mac-first app: install, create a player (name, skin, personality), connect, play; no terminal.
- **Acceptance criteria:**
  - [ ] Signed, notarized macOS build with auto-update; Windows decision recorded. (auto)
  - [ ] First-run to in-game agent <= 10 minutes median for testers. (testers)
  - [ ] Every failure on the onboarding path has a plain-language message and a fix. (review)
- **Verification:** tester sessions, timed.
- **Quality bar (subjective):** premium, calm, low-friction; founder signs off on look and flow. (founder)
- **Dependencies:** B1, B3.
- **Evidence:** none.
- **Known limitations:** —

### B3 — Model provider, cost and offline behaviour
- **Status:** Not started
- **Objective:** Users can run it affordably with a clear, honest cost model; it degrades safely without a model.
- **Acceptance criteria:**
  - [ ] Supported provider auth for consumers (user key or our service), cost per play-hour measured and shown. (auto)
  - [ ] Hard spending caps enforced client-side. (auto)
  - [ ] Optional local model path evaluated; decision in DECISIONS. (review)
- **Verification:** cost telemetry over 10 play-hours.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A5.
- **Evidence:** none.
- **Known limitations:** —

### B4 — Security and safety
- **Status:** Not started
- **Objective:** Safe to run on a personal machine and in other people's worlds.
- **Acceptance criteria:**
  - [ ] Threat model written (chat injection, malicious servers, world content, local IPC, updates). (review)
  - [ ] Security review with no open high/critical findings; dependency audit clean or justified. (review)
  - [ ] Anti-griefing: will not destroy others' builds, steal, or kill players unless the role and server rules allow it. (auto)
  - [ ] No secrets in logs/telemetry (automated scan). (auto)
- **Verification:** review document + scenario tests.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A5, B1.
- **Evidence:** groundwork: loopback-only server, no runtime code execution.
- **Known limitations:** —

### B5 — Reliability and observability
- **Status:** Not started
- **Objective:** Works for strangers' machines and worlds, and problems can be diagnosed.
- **Acceptance criteria:**
  - [ ] >= 99% of tester sessions end without crash (N >= 100 sessions). (testers)
  - [ ] 8-hour soak passes resource budgets. (auto)
  - [ ] Opt-in diagnostics bundle the user can review before sending. (review)
- **Verification:** beta telemetry (opt-in), soak.
- **Quality bar (subjective):** n/a.
- **Dependencies:** A10, B2.
- **Evidence:** none.
- **Known limitations:** —

### B6 — Accessibility and UX polish
- **Status:** Not started
- **Objective:** Usable by ordinary players, including those using assistive settings.
- **Acceptance criteria:**
  - [ ] App UI keyboard-navigable, screen-reader labelled, readable contrast (checked). (review)
  - [ ] In-game chat alone is enough for normal use; settings reachable from chat and app. (auto)
  - [ ] Plain-language help and FAQ. (review)
- **Verification:** accessibility checklist; tester feedback.
- **Quality bar (subjective):** founder approves the experience end to end. (founder)
- **Dependencies:** B2.
- **Evidence:** none.
- **Known limitations:** —

### B7 — Legal, licensing and distribution
- **Status:** Not started
- **Objective:** Shippable without legal or licence risk.
- **Acceptance criteria:**
  - [ ] Dependency licence audit and NOTICE file; no AGPL/incompatible code. (review)
  - [ ] Minecraft EULA / usage guidelines compliance reviewed; naming and branding checked. (review)
  - [ ] Privacy policy and AI disclosure text; founder approves release channel and licence. (founder)
- **Verification:** documents in `docs/`.
- **Quality bar (subjective):** n/a.
- **Dependencies:** none (can start anytime; must finish before release).
- **Evidence:** provenance notes in DECISIONS; no licence audit yet.
- **Known limitations:** —

### B8 — Public beta
- **Status:** Not started
- **Objective:** Real users validate the product before v1.0.
- **Acceptance criteria:**
  - [ ] >= 20 consenting external testers, >= 50 sessions, feedback triaged into TASTE/roadmap. (testers)
  - [ ] Median tester satisfaction >= 4/5 and "would recommend" >= 60%. (testers)
  - [ ] No open release-blocking defects. (auto)
- **Verification:** beta survey and issue tracker.
- **Quality bar (subjective):** testers describe it as a player, not a bot.
- **Dependencies:** B1-B7.
- **Evidence:** none.
- **Known limitations:** —

## Gate C — Competitive Superiority
Demonstrably better overall Minecraft gameplay than Sei and other relevant competitors, measured
under fair, documented, comparable conditions. No superiority claim before this gate passes.

**Gate C exit criteria**
- [ ] All C milestones Done. (auto)
- [ ] Published-internally comparison report with methods, raw results and limitations, reviewed by the founder. (founder)

### C1 — Competitive landscape (runs during Alpha)
- **Status:** Not started
- **Objective:** Know what the best alternatives actually do, from primary sources and firsthand use.
- **Acceptance criteria:**
  - [ ] `docs/research/landscape.md` covers Sei, Mindcraft and >= 3 others: claims vs source evidence vs firsthand observation vs unknowns, with dates/revisions. (review)
  - [ ] Firsthand Sei session on its supported setup (needs founder approval for account/cost). (review)
  - [ ] Gap/opportunity list that feeds criteria here; changes logged. (review)
- **Verification:** document review.
- **Quality bar (subjective):** no invented weaknesses.
- **Dependencies:** founder approval for any account or spend.
- **Evidence:** only the seed list in `docs/RESEARCH.md`; Pathfinder studied in depth (`docs/research/locomotion.md`).
- **Known limitations:** —

### C2 — Comparative benchmark protocol
- **Status:** Not started
- **Objective:** A fair, repeatable way to compare products on the same scenarios.
- **Acceptance criteria:**
  - [ ] Shared scenario set (come, follow, mine together, protect, idle, chat comprehension, survival night) runnable against each product within its terms of use. (auto)
  - [ ] Blind playtest protocol: testers play both without knowing which is which; pre-registered dimensions and analysis. (review)
- **Verification:** protocol document + dry run.
- **Quality bar (subjective):** n/a.
- **Dependencies:** C1, Gate A.
- **Evidence:** none.
- **Known limitations:** —

### C3 — Head-to-head results
- **Status:** Not started
- **Objective:** Evidence that ours is the better Minecraft experience.
- **Acceptance criteria:**
  - [ ] Blind preference for ours overall >= 60% with N >= 20 testers, binomial p < 0.05. (testers)
  - [ ] Not significantly worse on any pre-registered core dimension (movement, cooperation, chat, initiative, reliability). (testers)
  - [ ] Objective scenarios: at least parity on every shared scenario, better on movement and cooperation. (auto)
- **Verification:** C2 protocol.
- **Quality bar (subjective):** testers spontaneously describe ours as more like a real player.
- **Dependencies:** C2, Gate B (or a release candidate).
- **Evidence:** none.
- **Known limitations:** —

### C4 — Close remaining gaps
- **Status:** Not started
- **Objective:** Fix every dimension where C3 shows us behind, then re-run C3.
- **Acceptance criteria:**
  - [ ] Each C3 deficit has a fix and a re-measurement. (auto)
- **Verification:** C3 re-run.
- **Quality bar (subjective):** n/a.
- **Dependencies:** C3.
- **Evidence:** none.
- **Known limitations:** —

<!-- roadmap:end -->

## Parking lot (not scheduled; needs a gate to justify it)
Multiple agents per world; voice / proximity chat; server-side hosting; learned motor policies;
Fabric/Baritone client adapter; Rust planner (DECISIONS has triggers); live view / debug UI;
CI on GitHub Actions; Windows build (decision due in B2).

## Criteria changes
- 2026-11-26: A0 raised: agent-independence and fresh-clone criteria added (founder instruction: the repo must outlive any one coding agent, provider or machine). Nothing lowered.
- 2026-11-26: roadmap created. Baseline criteria set; nothing lowered.
- 2026-11-26: A1 raised: visible swimming pose and safe cliff dives into water, from the founder's swimming playtest (TASTE).
- 2026-11-26: A1 "head-vs-travel <= 5 deg" unticked: ticked earlier on 2-rep evidence, fails at 5 reps (natural 5.1). Swim keep-up measured outside breath trips (the tester has water breathing, the agent must surface); overall gap is still reported. Nothing lowered.
- 2026-11-26: A1 raised again: breath reflex + air-source criterion; A6 gains an underwater-work criterion (founder asked for breath handling that scales to underwater missions).
- 2026-11-26: A1 raised: swimming criteria added (auto + founder) after founder playtest feedback (TASTE 2026-11-26).
