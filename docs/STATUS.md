# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A12 God mode: the world mod** (from 2026-11-30, 3 missions; founder direction, TASTE "god mode"), slice **S4b**; A6 mission 3 (natural-seed iron) resumes after it. Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

Runner: one fresh session per mission, Claude Code and Codex (`codex exec`), under a self-repairing supervisor; `npm run dashboard` to watch and steer (AGENTS.md "Autonomous runner", DEVELOPMENT "Supervisor and self-repair"). Project renamed GMI, bot `GMI_Alpha` (2026-11-28, TASTE). Detail: `docs/archive/status-2026-11.md`.

## A12 God mode (Active from 2026-11-30, 3 missions)
**Mission 1 (done 2026-11-30, 90a2ec6-10bf69b): the mod, the server on Fabric, gathering on it.** 4 of 7 criteria ticked (setup, find, far-stone gathering, volumes; evidence in ROADMAP A12). Verified: `npm run god -- --save` (`bench/god/2026-11-30T09-21-25-408Z.json`: every endpoint, 512-block finds with no lost tick), `npm run scenarios -- --scenario far_stone --reps 3 --save-summary` 3/3 (`bench/scenarios/2026-11-30T09-19-50-681Z.json`), regressions `gather_logs`, `stone_pickaxe`, `mine_iron_hidden` 3/3 on Fabric, `npm run check`. Open: the mind and chat can't ask the world yet, events aren't in the mind's observation (both mission 2), founder play. Harness bots know the world only in scenarios marked `god`.

**Mission 2 progress (wip, not verified):** the `world` tool is written (`askWorld` in `act/god.ts`, gateway `WORLD_TOOL`/`WORLD_LINE`, chat and mind contexts; unit test passes) and `npm run god:chat` (`scripts/chat/god.ts`) is the live probe, never completed (stopped by the founder; it may have left a chest with diamonds ~30 blocks under spawn in the test world; gamerules restored). Next: run `npm run god:chat -- --save` once.

**Mission 2 charter.** Outcome: the model knows everything too. A `world` tool for chat and the mind (find a block kind, where a player or mob is, what's at a place, nearest structure or biome) whose answers it uses in a decision; world events (breaks, places, deaths, chat, joins) in its observation. Sufficient: a scripted chat probe ("where's the nearest village?", "where is <player>?", "get me diamonds" goes straight to the nearest) passes on the model, and one mind-loop decision uses an event. Deferred: writing volumes, MCP prompt-to-build (Parking lot).

## A6 Core gameplay skills (from 2026-11-28, 4 missions, 2 done; paused for A12)
A6 resumes after A12 for natural-seed iron, its remaining P0. ROADMAP records the S4 budget and A7 reassessment.

**Missions 1–2 (2026-11-28).** Protected gathering and travel digging and placing both met their criteria. The commands, run IDs and limitations are in ROADMAP A6. One physics stall after two digs on the first freshly built pit did not recur in the following 30 runs.

**Independent review fix (2026-11-28):** travel rechecks protection just before each dig (kept in cross-review; evidence in ROADMAP A6).

**Mission 3 charter (natural-seed iron, A6 P0 "wooden -> stone -> iron pickaxe in <= 20 min game time in >= 4/5 seeds"):** user-visible outcome: dropped on an unknown seed with nothing, it gets an iron pickaxe within 20 game minutes as a player would. Today it does this 3/3 in the prepared `grove` arena (129-148 s), but on a natural surface its staircase only steps down through rock. Sufficient: 5 natural seeds (forest or plains starts, the Dragon Run harness, `docs/benchmarks/dragon-run.md`), at least 4 reach `iron_pickaxe` within 24000 ticks; first find what fails on 1-2 seeds before changing anything. Likely work: the staircase down through dirt and gravel (now that travel can dig, reuse `planWork` with a goal below), exploring for exposed stone or caves. Deferred: suffocation reflex, lava burning, tool wear (R10 residue).

**Mission 3 progress (wip, not met):** `npm run natural`; both valid runs failed at fc5fa5b; details in `docs/archive/status-2026-11.md` (moved 2026-11-30). With god mode its scouting may no longer be the blocker: rerun first.


## Earlier slices
S1-S4 results (and the 2026-11-28 A7/A9/A11/A8 closures) and pending playtests: ROADMAP evidence, `docs/archive/status-2026-11.md` ("Earlier slices").

## Next action
1. **A12 mission 2: the model knows everything** (charter above).
2. **A6 mission 3: natural-seed iron** (charter and progress above; the pre-dig fix review is done, kept). Mission 4 remains the shelter blueprint executor or reassessment.
3. Playtests E, F and A–D are queued. **Founder steering 2026-11-28 22:17 (TASTE "one agent first"):** no team/coordination work until the founder asks; every mission goes to a single agent's competence. (The A7 team entry point and chest-read progress from the Codex review stay noted in its review, not scheduled.)
4. If the founder declines deferring the two Uncommon cases: splash first (judge the burst on the target's inflated box; the hypothesis is in the archive), then the elytra landing.
5. From the review: future model comparisons should report failures per task and progression as well as counts, with more than one run per model. Re-measure Cost after anything that grows the mind's prompt or wake rate (the margin is thin on busy play; `structures_seen` and `people` add tokens only when there is something to say).
6. From the A9 review (`docs/reviews/2026-11-28-a9-runner-review.md`, all A9 criteria and A7 "protect me" reproduced; three small fixes): when cheap and on the way (P2), drop a mob sighting it saw die (`entityDead`), and check why "what was the last thing I asked?" gets the order wrong (2 of 5 scored reps).

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); sprint-swim speed vs wiki unresolved.
- Follow tests use scripted testers; no human reference runs yet. Perception (`docs/benchmarks/perception-coverage.md`): no structured skyline past 16 blocks (`look` only), structures read by heuristics (A9 limitations), gifts not attributed, the 10 nearest entities only (clutter such as dropped items can crowd mobs out; `inspect` a kind lists all). Chat sometimes answers one question twice (the model's line and a fast-path report, e.g. "what are you holding", "where are you"). Sight is flat colours, entities as boxes, the head doesn't turn for a look. Last criteria ticked 2026-11-28: A6 "Travel digs and places" (A6 mission 2). Adapting: only a player's request whose line went to the model is re-decided, once per kind of change; a failed step is replanned only for `run`/`store`/`take` (a `give` of something it never got just fails); a program a reflex interrupted restarts from the top, so its first `mine` can fail on a block it already mined (the replan covers it). Input step: no lead for our own motion on arrows (a shot on the move misses at 10 blocks), the pitch spring takes ~25 ticks to look 85 degrees down, our sneak stops 0.14 past an edge (vanilla 0.3).
- Player-built blocks (A6 mission 1): a build of natural blocks only it never saw being built is not recognised; blocks set by command beside a player count as that player's; generated structures with made blocks are protected too; `npm run memory` doesn't show `built.json` yet.
- Mining down: `mine` won't break the floor under its own feet over a drop (0e3d730), but `get`'s built-in tunnelling has its own digging and wasn't checked for the same case. `tag_swing_get` fails intermittently with `no_source` on repeated reps (rep 0 passes; 1/4 without this session's changes too): a harness flake, skipped.
- Natural worlds (Dragon Run, `docs/benchmarks/dragon-run.md`): no suffocation reflex (seed 14 died in its own pillar); out of lava it still burns 15 s; it can wear out its iron pickaxe on cobblestone; explores for trees in 100-block hops (desert spawns); in a narrow underwater squeeze the breath reflex can snag on a corner.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: blocks in sight, then a remembered ore (A9); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat and the mind loop default to Opus 5.5 (founder, 2026-11-27; mind reaction bar 2.5 s, $5 per play-hour budget and $5 per bot session, TASTE 2026-11-27; measured ~1.5-1.7 s and ~$0.01 a chat call, mind 2.3 s p50 and $3.07 per play-hour; `GMI_CHAT_MODEL=claude-haiku-5-5` for the old default). Haiku 5.5 chat: 95.5% held-out in one fixed scene; keyword fallback offline. It sometimes answers state questions in its own words; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs, independent just stops, rival refused; roles reset on restart. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance); a mind-owned `give` stalled 46 s in `approach` once (2026-11-27 session, not reproduced). A seed placed right after tilling was refused once ("the block is still air"; set 9 tuned run, passed before).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-28: it remembers places you name ("this is my base"), an unfinished request across a restart, who it met and where it saw mobs, lava, drops and villages, and it can mine beside you; what it learns is in `.local/agents/GMI_Alpha/`), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] God mode (A12): `npm run server:start` (now Fabric + the world mod; the first start builds the mod), a fresh `npm run bot`, then stand somewhere with stone, a tree or ore well out of its sight and ask "get me 10 cobblestone" or "get me some coal": it should walk straight to the nearest without wandering. Feeds the A12 founder criterion.
- [decision] Defer the last two failing cases of A11 "Uncommon mechanics" (a splash potion thrown at a mob: the safe throw window is only ~6.0-6.5 blocks; landing an elytra glide) to the backlog as P1, to be resolved by Gate D with D4 expert parkour/D3 combat, so the persistence work (A9) can go ahead? The other 10 of 12 uncommon requests work. Recommendation: yes. Both are rare in ordinary play, and each needs precise vanilla geometry work. Deferring a P1 needs your OK; until then the criterion stays open.
- [playtest] Mining together (A7): playtest F (`--arena quarry`, bring a pickaxe, say "let's mine" and tunnel in). Feeds the A7 founder criterion.
- [playtest] Its own player (S4, the mind loop, now with sight): playtest E (`--arena grove`, then just watch it; build something in front of it and ask "does that look right?"). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
