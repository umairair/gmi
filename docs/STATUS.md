# Current project state

The session handoff for any coding agent (start with `AGENTS.md` and `npm run resume`). Active milestone: **A11 Full control and learning** (reopened 2026-11-28), slice **S4 "Its own player"** continued. Criteria and evidence: `docs/ROADMAP.md` (`npm run roadmap`). Past mission logs: `docs/archive/` (read on demand) and git history.

Runner (2026-11-27, merged bdd8324): `npm run dashboard` watches and controls it (pause, resume, stop, abort, live steering, settings); prompts may carry "Runner note" (stuck criterion) or "Founder steering" blocks (AGENTS.md "Autonomous runner"). First real session 2026-11-28 (A8 mission 7): a live steering message (the founder's answer to a `[decision]`) arrived mid-session and was acted on.

**Runner with two providers (2026-11-28, founder directive, TASTE):** Claude Code runs most sessions; Codex (ChatGPT Plus, sandboxed `codex exec`) runs reviews of Claude's work, stuck criteria, founder requests ("Ask Codex next"), fallback while Claude is limited and an occasional mission; Claude cross-reviews Codex's commits next (AGENTS.md "Autonomous runner"). Verified on real sessions of both and a fake-CLI failure simulation: `docs/reviews/2026-11-28-provider-activation.md`. Open: the first live Codex mission plus Claude's automatic cross-review on main (expected in the first sessions after activation).

## A11 charter (2 further missions, 2026-11-28)

- Compare Opus 5.5 and Haiku 5.5 playing through the same interface. Mission 1 covers the ten-minute grove session per model. Count own goals marked done and all arbiter task failures, with completed tasks, deaths and inventory for context. Start each run with fresh agent state, the same world seed, arena and player script. Judge Opus at least as good only if it completes at least as many goals and fails no more tasks. Keep the results even if they tie or favour Haiku.
- The blind request comparison is also required. The existing first runs tied 19/20 on set 10 at e2c40fc. Use a fresh independently written scoring set for a new first-run comparison, on the identical gameplay revision. Do not tune between models.
- Mission 2 targets the remaining comparison or the shared interface misses in uncommon mechanics. Reassess after two missions. Founder playtest E remains open.

**A8 Verified** after mission 8. Own goals, interruption and return, unattended gear growth and unprompted chat have named evidence in ROADMAP. Dragon Run stages 1–2 reached 3/17 across revisions and moved to R10 with founder approval. Only founder playtest E remains in A8. Mission details in `docs/archive/status-2026-11.md` and `docs/benchmarks/dragon-run.md`.

## S4 on A11 (done 2026-11-27, 5d0c417-aa635fe; detail `docs/archive/status-2026-11.md`)
Primitives for every input, programs at 20 Hz, the mind loop, give and chests, skills, lessons, sight, night shelter (`docs/benchmarks/mind-loop.md`). A11 "Cost" ticked 2026-11-27 (budget $5 per play-hour on Opus, founder-delegated, TASTE). A11 open: "Founder" (playtest E), "Uncommon mechanics", "Better model".

## Earlier slices (detail: ROADMAP A1-A6 evidence, `docs/archive/status-2026-11.md`)
S1 "Survive the night with me" (A3, Verified 5f52df0; playtest A pending). S2 "Talk to me" (A5: Haiku 5.5 chat, held-out 105/110; playtest C pending). S3 "Let's get iron" (A6: iron pickaxe from empty, 3/3; open: travel digging/placing, protected regions, natural-seed iron; playtest D pending). A1 locomotion Verified, founder criteria pending (playtest B). How it works: ARCHITECTURE.

## Next action
1. Run the paired A11 grove sessions with saved goal and task outcomes. Then finish the blind scoring comparison and revisit uncommon mechanics within the budget above.
2. Founder playtest E, then A–D when available. Subsequent S4 milestones are A9 and A7.

## Known limitations
- Riding: reflexes and locomotion don't run in a vehicle (mineflayer's physics tick is off; only programs keep a clock); boats on still water only; mounts without charged jumps or dashes; pig/strider/camel steering not run.
- Swim-pose 0.6 hitbox not modelled (conservative 1.8); sprint-swim speed vs wiki unresolved. Bubble columns refill air on 1.21.11 (**Measured** 2026-11-28, magma and soul sand), but the reflex reaching one far off in a tight space is unshown.
- Route planning up to ~120 ms on 120-block natural routes (spread over ticks; partial-route start after 200 ms).
- Follow tests use scripted testers; no human reference runs yet. Perception (`docs/benchmarks/perception-coverage.md`): no structured skyline past 16 blocks (`look` only), structures as wholes and threats not remembered, gifts not attributed, the 10 nearest entities only (clutter such as dropped items can crowd mobs out; `inspect` a kind lists all). Chat sometimes answers one question twice (the model's line and a fast-path report, e.g. "what are you holding", "where are you"). Sight is flat colours, entities as boxes, the head doesn't turn for a look. Last criteria ticked 2026-11-27: A8 30-minute run and unprompted chat (mission 4). Adapting: only a player's request whose line went to the model is re-decided, once per kind of change; a failed step is replanned only for `run`/`store`/`take` (a `give` of something it never got just fails); a program a reflex interrupted restarts from the top, so its first `mine` can fail on a block it already mined (the replan covers it). Input step: no lead for our own motion on arrows (a shot on the move misses at 10 blocks), the pitch spring takes ~25 ticks to look 85 degrees down, our sneak stops 0.14 past an edge (vanilla 0.3).
- Natural worlds (Dragon Run, `docs/benchmarks/dragon-run.md`): no suffocation reflex (seed 14 died in its own pillar); out of lava it still burns 15 s; it can wear out its iron pickaxe on cobblestone; explores for trees in 100-block hops (desert spawns); in a narrow underwater squeeze the breath reflex can snag on a corner.
- Task resume restarts the skill (fine for movement and eating; long skills will need progress kept in world state); eating while moving is not modelled.
- Gathering: only blocks in sight count (no memory); digs for unseen ore by tunnelling (limits: ROADMAP A6); mines what it reaches standing beside a block (top logs of tall trees left). Giving and chests: the nearest container in sight unless the model names one (`at`); an interrupted program restarts from the top (a give can throw twice).
- Play styles: values are first guesses; the style resets when the bot restarts; Human's reaction delay costs the lava-lane creeper case (R9).
- Chat and the mind loop default to Opus 5.5 (founder, 2026-11-27; mind reaction bar 2.5 s, $5 per play-hour budget and $5 per bot session, TASTE 2026-11-27; measured ~1.5-1.7 s and ~$0.01 a chat call, mind 2.3 s p50 and $3.07 per play-hour; `AI_PLAYER_CHAT_MODEL=claude-haiku-5-5` for the old default). Haiku 5.5 chat: 95.5% held-out in one fixed scene; keyword fallback offline. It sometimes answers state questions in its own words; nothing can follow a `follow` in one line; roles: bodyguard follows closer and intercepts mobs, independent just stops, rival refused; roles reset on restart. Rust crate is a placeholder by decision.
- `npm audit`: 6 moderate advisories via `uuid` in Mineflayer's auth deps; unused in offline mode.
- Harness: arenas are pinned to plains (`fillbiome`); `Tester did not settle` and smoke's `tester teleport did not separate players` (follow stage) are known, skipped harness flakes. A short program `goto` stalled once without arrived/failed (not reproduced; now bounded by distance); a mind-owned `give` stalled 46 s in `approach` once (2026-11-27 session, not reproduced). A seed placed right after tilling was refused once ("the block is still air"; set 9 tuned run, passed before).

## Founder playtest
Scripts A-E (what to say and watch for, about 5-10 minutes each): `docs/PLAYTESTS.md`. Minecraft 1.21.11 -> Multiplayer -> Direct Connect `localhost`.

## Founder input wanted
Tagged lines are alerted by the session runner (AGENTS.md "Autonomous runner"); remove a line once handled. Every playtest: `npm run server:start`, then a freshly started `npm run bot` (the code changed on 2026-11-27, last at 19:50: it now hears, notices what happens around it, remembers where it saw things (`.local/agents/Sol_AI/worlds/`) and can `inspect`; its own goals at 18:20; it keeps what it learns in `.local/agents/Sol_AI/`), then the arena line from `docs/PLAYTESTS.md`.
- [playtest] Its own player (S4, the mind loop, now with sight): playtest E (`--arena grove`, then just watch it; build something in front of it and ask "does that look right?"). Feeds the A11 founder criterion.
- [playtest] Night survival (S1): playtest A (`--arena field --night`, say `follow me`). Ticks or rejects the A3 founder criterion.
- [playtest] Swimming, breath trips and cliff dives: playtest B (`--arena pool`, then `--arena cliff`). Ticks or rejects the two A1 founder criteria.
- [playtest] Gathering, crafting, giving and chests (S3): playtest D (`--arena grove`). Feeds the A6 founder criterion.
- [playtest] Chat on Haiku 5.5 and bodyguard (S2): playtest C (`--arena field --night`); talk to it in your own words, multi-step too, and try things no command covers ("put a torch on that block", "close that trapdoor"). Feeds the A5 founder criterion.

## Open branches
- `roleplay` (origin, 6e724d1, 2026-11-27 02:38, unrecorded until now): chat `set_persona` tool ("be a pirate" talks in character, "be yourself" clears it). Not merged and not reviewed; it predates the A11 tools and touches `tools.ts`/`gateway.ts`/`agent.ts`, so it needs a rebase. Merge only if the founder wants personas (A5/A8 personality); otherwise leave it.
