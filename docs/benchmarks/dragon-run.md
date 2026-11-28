# The Dragon Run, stages 1-2 (ROADMAP A8)

EVALUATION "The Dragon Run": a fresh random seed it has never seen, normal survival, no privileged information, no human help. A8 asks for stages 1 (first night survived) and 2 (iron tools and a shelter) on >= 5 unknown seeds, >= 3/5.

**Command.** Each seed is a fresh world on a disposable server (never the playtest one; `--seed` refuses unless `MC_SERVER_DIR` points elsewhere), played in back-to-back 10-minute legs by the full agent (mind loop, chat, sight) on the default model (Opus 5.5), with nobody else on the server:

```
export MC_SERVER_DIR=.local/server-dragon MC_PORT=25567 MC_RCON_PORT=25577
npm run mind:session -- --minutes 10 --seed random --save          # leg 1: world day 0, 0 to ~12000 (dawn to dusk)
npm run mind:session -- --minutes 10 --continue <state dir> --save # leg 2: the first night; leg 3 when stage 2 isn't reached yet
```

A seed gets at most 3 legs (30 minutes of play, about a day and a half of world time). The legs were run two or three seeds at a time on separate disposable servers (`.local/server-dragon`, `-dragon2`, `-dragon3`). The summaries' `dirty` flag is true when other seeds' untracked summaries were in the tree; the code was the commit shown.

No arena, no setup commands, no teleport, no time or weather changes: it starts where the world spawns it, empty-handed, at the world's own dawn; difficulty easy (the server's setting). The stages, sampled every 2 s, go to `<state dir>/dragon.json` and into each leg's summary (`dragon.stages`):
- **Stage 1, first night:** alive at the first dawn (world time 24000) with no death before it.
- **Stage 2, iron tools and a shelter:** an iron pickaxe in its inventory, and sheltered for at least half of the first night's samples (world time 13000-23000). **From mission 8 (2026-11-28) sheltered means enclosed:** the open cells around it, joined face to face, number at most 400, so nothing can walk in. That covers a walled-in cell, a hut with its door shut, a tunnel or staircase with its way in blocked, or a small closed cave room. A tunnel open to the surface or broken into a cave doesn't count. **Up to mission 7 it was the walls test:** a solid block over its head within 4, and beside its feet and head within 4 in each of the four directions. That test called a sealed straight tunnel open and an open staircase shut. It is still logged as `walledShare`. Walls and a roof in daytime (a mining tunnel) don't count on their own.

## Runs

| Seed | Code | Legs | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | Notes |
|---|---|---|---|---|---|---|---|
| -1590307001622091 (seed 1, development run) | 0db2c1b (leg 1 dirty: the shelter rule changed after it) | 2 | no | no | 1 (drowned at dusk, leg 2) | $1.06 | leg 1: stone tools, 145 cobblestone, coal, 20 hp, then tunnelled for iron. Leg 2 began in its tunnel, which had opened into a roofed aquifer: it drowned 34 s in. Causes, fixed at c25ebe4: mineflayer set our air from nearby fish (so the reflex went late), the reflex floated up from above the pocket, and the tunnel let the water in. Before the fixes, so not one of the five. `bench/mind/session-2026-11-27T22-16-46-391Z.json`, `...22-27-32-556Z.json` |
| -1183908723207943 (seed 2) | c25ebe4 | 2 | **yes** (dawn at 20 min) | **yes** (iron pickaxe at 16 min; sheltered 91% of the night) | 0 | $1.19 | spruce taiga. Day: logs, stone tools, a shelter goal at dusk; then it mined a staircase down through the night and came out with an iron pickaxe, axe and sword, 173 cobblestone, 7 raw iron; 20 hp. Its night shelter was its own mine. `bench/mind/session-2026-11-27T22-59-49-420Z.json`, `...23-09-55-519Z.json` |
| -848240077258153 (seed 3) | c25ebe4 | 3 | **yes** (dawn at 20 min) | no (no iron in 30 min) | 0 | $0.92 | acacia savanna with no stone in sight: wooden and stone pickaxes, then at dusk walled itself in with planks (`enclose`) and sat out the night (100% sheltered). Leg 3: 124 cobblestone, 59 diorite, copper, but `get raw_iron` gave up (`no_source`) and its own staircase programs kept stopping at caves (`nothing_there: air at ...`). `...23-00-09-475Z.json`, `...23-10-15-172Z.json`, `...23-20-16-145Z.json` |
| -619861217655868 (seed 4) | c25ebe4 | 3 | **yes** (dawn at 20 min) | no (no iron in 30 min) | 0 | $1.56 | jungle hills: stone tools and 122 cobblestone; walled in at dusk (58% of the night sheltered), then mined. `get raw_iron` failed in 0-3 s from the hillside (no rock in sight at its height), and its own staircases hit caves. `...23-20-28-979Z.json`, `...23-30-36-060Z.json`, `...23-40-36-933Z.json` |
| 231304605593887 (seed 5) | c25ebe4 | 3 | **yes** (dawn at 20 min; 11 hp) | no (no tools) | 0 | $1.53 | desert spawn by a warm ocean: no tree in sight, it walked about 800 blocks in 100-block hops before a mangrove swamp at 7.5 min; 8 logs, wooden and stone pickaxes by the end of leg 3. Out in the open at night (9% sheltered), took damage, food 5 and never ate. `...23-30-35-254Z.json`, `...23-40-44-744Z.json`, `...23-50-45-614Z.json` |

At c25ebe4 (seeds 2-5): stage 1 on **4/4**, stage 2 on **1/4**. Iron was the blocker on two seeds. The built-in `get raw_iron` only tunnelled from rock it could see at its own height, ran out of its 96-block dig budget around y 57, and branched from the top of its staircase. Changed at f77e73e (it now stairs down through soil, keeps descending while well above the ore, branches from the bottom, and digs up to 192 blocks; in seed 4's world, 2 raw iron in 4 minutes from its spawn, where it had found none). Seeds 6 onwards run at f77e73e.
| 838809223801452 (seed 6) | f77e73e | 3 | **yes** (dawn at 20 min) | **yes** (iron pickaxe at 20.7 min; sheltered 67% of the night) | 0 | $0.94 | oak forest: stone tools and a furnace on day 1, mined through part of the night (219 cobblestone, 4 raw iron), smelted and crafted the pickaxe just after dawn. Ended leg 3 at 4 hp (cause not logged). `bench/mind/session-2026-11-28T00-30-21-660Z.json`, `...00-40-27-830Z.json`, `...00-50-28-627Z.json` |
| 337082396787714 (seed 7) | f77e73e | 3 | **yes** (dawn at 20 min; 2 hp) | no (no iron) | 0 | $0.53 | lost 18 hp in about 25 s at 5 min while gathering stone near a drop (cause not logged), then spent the rest of the 30 minutes walled in "to heal" at 2 hp with no food: health doesn't come back without food, and it never went for any. `...00-30-46-600Z.json`, `...00-40-53-608Z.json`, `...00-50-54-345Z.json` |
| 6781720662045 (seed 8) | f77e73e | 3 | **yes** (dawn at 20 min) | no (no iron) | 1 (leg 3, after dawn) | $1.44 | spruce: stone tools, walled in all night with nothing to do (100% sheltered, $0.19 for the leg). Leg 3: `get raw_iron` tunnelled, then it went from 20 hp to dead in 12 s in its tunnel (no cause logged, no breath or lava events; its next program was "clear gravel and shelter", so possibly suffocation under gravel: **Hypothesis**). 183 cobblestone, no iron. `...00-31-11-605Z.json`, `...00-41-18-641Z.json`, `...00-51-19-578Z.json` |

## Result (2026-11-28)

**Measured:** after the drowning fixes, stage 1 (first night survived) on **7/7** seeds (2-8), and stages 1-2 together on **2/7**: seed 2 at c25ebe4 and seed 6 at f77e73e (1/3 at f77e73e). **A8's criterion (>= 3/5) is not met.** Spend $0.53-1.56 a seed (Opus 5.5).

What keeps it from stage 2, by seed:
- **Iron** (3, 4, 8; partly 7): the built-in iron search gave up or ran dry (fixed in part at f77e73e: seed 6 found iron with it, seed 8 didn't), and its own staircase programs stop at the first cave (`nothing_there: air at ...`).
- **Food and healing** (5, 7): it never ate or hunted in 30 minutes. At 2 hp it waited walled in to heal, but health doesn't regenerate without food.
- **Idle nights** (3, 7, 8): walled in at dusk, it sat out the whole night (10 of its 30 minutes) instead of mining down from inside the shelter, as a player would.
- **Wood far away** (5): a desert spawn, trees about 800 blocks off.
- **Unexplained damage** (6, 7, 8): sudden large hp losses with no cause in the log (the hurt wake and `died` don't carry a damage source).


## Mission 6 re-runs (2026-11-28): seeds 7 and 8 again, after the blocker fixes

Known seeds (re-runs of failures, so not among the five unknown seeds the criterion needs), 3 legs each at 3f32cef (food, healing and night lines in the mind prompt, a hunger wake, damage causes, `mine` of an open cell passes; leg 1 of seed 7 at 3f32cef, the rest at 3fb2d4c, a docs-only commit after it). Same command as above.

| Seed | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | What changed |
|---|---|---|---|---|---|
| 337082396787714 (seed 7) | **yes** | no (stone tools; no iron) | 0 | $1.78 | The damage log explains the old mystery: at 5.5 min, gathering stone for a sword, it walked into a surface lava pool (`lava`, then `on_fire` for 14 s: 20 -> 4 hp). It then chose the goal "find food and shelter" itself, looked for apples and animals, walled in at dusk (sheltered 100% of the night) but mined only briefly, then waited for day at 4 hp. At dawn it walked out, killed chickens and a pig, built a furnace, cooked and ate: **20 hp by the end** (before: 2 hp for 25 minutes, never ate). `bench/mind/session-2026-11-28T01-13-00-045Z.json`, `...01-23-06-197Z.json`, `...01-33-06-887Z.json` |
| 6781720662045 (seed 8) | **yes** | no: **iron pickaxe during the night** (leg 2), but sheltered only 20% of it | 0 | $1.49 | Stone tools and coal on day 1, then `get raw_iron` at dusk and mined all night (before: 100% walled in, idle). Its tunnels opened into caves at y 9-15, where a skeleton, a zombie and cave spiders hit it (every loss now logged with its cause); it smelted, made an iron pickaxe, sword and axe, then at food 7 chose "find food" itself. Ended at 9 hp. `...01-13-19-873Z.json`, `...01-23-25-984Z.json`, `...01-33-26-634Z.json` |

**Measured:** eating and healing, using the night and damage causes work as intended on the seeds that showed the problem. What's still in the way of stage 2: mining at night in open caves isn't sheltered (seed 8), and a hurt agent waits for day instead of mining (seed 7). Fixed after these runs (9129a6e, not yet run on seeds): gathering leaves blocks touching lava it can see, and at night the mind walls off caves its tunnels open into.

## Mission 7 (2026-11-28): five fresh seeds at one code state

Five unknown seeds (drawn with `Math.random`, numbered 9-13 here), 3 legs each, three then two at a time on `.local/server-dragon{,2,3}`, same command (a negative seed is passed as `--seed=<n>`: `--seed -16...` is read as a flag). The summaries' commits are 8ebe33f, 0c499f4, 2869315 and 2e7bd85: docs-only commits in between, `adapter/`, `scripts/mind/` and `scripts/server.sh` identical (`git diff --stat 8ebe33f 2e7bd85 -- adapter scripts/mind scripts/server.sh` is empty). Opus 5.5.

| Seed | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | Notes |
|---|---|---|---|---|---|
| -1637493263342807 (seed 9) | no (2 deaths on day 1) | no (stone pickaxe; sheltered 6%) | 2 (witch, 7.7 and 8.4 min) | $1.35 | spruce by a swamp: a witch at spawn. A `fight the witch` reflex held the body for 317 s at one spot without landing a hit (the witch out of reach), its own tasks below it and the mind waking to "nothing"; its potions then wore it down (38 `magic` hits) and it died, and again 45 s later going back for its things. Fixed after (below). `bench/mind/session-2026-11-28T04-05-19-645Z.json`, `...04-15-26-596Z.json`, `...04-25-27-370Z.json` |
| -949641764340487 (seed 10) | **yes** (dawn at 20 min) | no (no iron pickaxe; sheltered 42%) | 1 (drowned at 23.8 min, after dawn) | $1.04 | birch: stone tools and 142 cobblestone on day 1, mined through the night (334 cobblestone, 4 raw iron). At dawn it made an iron **sword** from its first iron (too little left for the pickaxe), then its own staircase program mined into an aquifer and it drowned in 11 s at one spot (the breath reflex had a bubble column 16 blocks off as its target and didn't move). `...04-05-44-463Z.json`, `...04-15-50-253Z.json`, `...04-25-51-177Z.json` |
| 404937868160848 (seed 11) | no (died at 3 min) | no: iron pickaxe at 23.4 min, sheltered 30% | 1 (spider, 3 min) | $1.43 | jungle: `get log` took it about 34 blocks down (a log in a ravine, **Hypothesis**: gather logs nothing between arrivals), where a skeleton and a spider killed it. Then stone tools, walled in underground, iron pickaxe, sword and axe by leg 3; 11 hp at the end. `...04-03-56-171Z.json`, `...04-14-03-237Z.json`, `...04-24-04-064Z.json` |
| 1508979547295586 (seed 12) | **yes** (dawn at 20 min) | no (no iron; sheltered 6%) | 1 (drowned at 22.4 min, after dawn) | $1.43 | oak: stone tools, cooked porkchop, a goal "mine down for iron" at dusk, but out of shelter almost all night. After dawn, mining coal under water: the breath reflex took it up, let go at 3 of 20 air because the task's target was dry, the route went back under and it drowned. Fixed after (below). `...04-36-08-567Z.json`, `...04-46-35-545Z.json`, `...04-56-36-346Z.json` |
| 1999268552092112 (seed 13) | **yes** (dawn at 20 min) | no: iron pickaxe at 20.1 min, but sheltered **47%** (the bar is 50%) | 0 | $1.22 | spruce: stone tools and a furnace on day 1, mined through the night (8 iron ingots by its end), iron pickaxe at dawn, then sword, axe and 2 raw iron blocks; 20 hp at the end of every leg. The closest miss. `...04-36-31-883Z.json`, `...04-47-36-994Z.json`, `...04-57-37-662Z.json` |

**Measured:** stage 1 on **3/5**, stages 1-2 on **0/5** (2 iron pickaxes, neither with half the night sheltered). **Not met** (>= 3/5). $1.04-1.43 a seed, $6.47 for the five. Over all 12 counted seeds (2-13): stage 1 10/12, stages 1-2 2/12.

What failed, by cause: day-1 deaths (9: a stuck fight; 11: a ravine), drowning after dawn (10, 12), night shelter under half (10 42%, 11 30%, 12 6%, 13 47%), iron spent on a sword first (10).

**Fixed after the runs** (branch `fix/fight-no-progress`, merged at the end of mission 7; not yet run on seeds):
- A fight with no hit and no step closer for 10 s is given up and the reflex leaves that mob alone for 60 s (`tasks/combat.ts`; combat scenarios 8/8, `bench/scenarios/2026-11-28T04-16-22-752Z.json`).
- A program `mine` step that opens onto water or lava puts a block back and fails `water_behind` (shared with gather's tunnel plug); the mind's prompt says so, and that iron goes to the pickaxe first. New scenario `program_aquifer`, with tunnel_aquifer, mine_iron_hidden, gather_logs: 8/8 (`bench/scenarios/2026-11-28T04-42-16-954Z.json`).
- The breath reflex, refilling at the top with a dry target, lets go only with 10 of 20 air back (was any). breath_pocket, follow_swim, follow_dive 6/6 (`bench/movement/2026-11-28T05-14-35-074Z.json`).
- **Measured** (1.21.11, a probe bot on the alt server in 1-wide roofed water columns): magma and soul-sand bubble columns both refill air (1 -> 20 in ~3 s; plain water drains it), so `bubble_column` air targets are valid. The open part is reaching one: in seed 10 the reflex didn't move toward a column 16 blocks off (the known underwater-squeeze snag).

## Mission 8 (2026-11-28): the last try inside Gate A

Shelter measured as **enclosed** from here (Protocol). Same command and servers as mission 7. Seeds 14-16 ran at 7ccd411 (9c2dec6 plus a dashboard-only change; the later leg commits add only `bench/` and `docs/`). A first attempt at 00:25 died in leg 1 with no summaries saved and isn't counted.

| Seed | Code | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | Notes |
|---|---|---|---|---|---|---|
| 1303818310291928 (seed 14) | 7ccd411 | **yes** (dawn at 20 min) | no: iron pickaxe at 17.1 min (night), enclosed **0%** (walls test 68%) | 1 (suffocated at 22.4 min, after dawn) | $1.77 | snowy taiga: stone tools and 84 cobblestone on day 1; at night the built-in `get raw_iron` mined down and up an open staircase all night: iron pickaxe and sword. After dawn its own "dig and pillar straight up" program left it inside a block: 12 hp to dead in 6 s (`in_wall`), the mind's fix came at 0 hp. `bench/mind/session-2026-11-28T06-02-36-458Z.json`, `...06-12-42-384Z.json`, `...06-22-43-427Z.json` |
| -386758836666265 (seed 15) | 7ccd411 | no (3 deaths on day 1) | no: enclosed 100% of the night, iron pickaxe after dawn (22.9 min) | 3 (lava at 1.1, 1.4 and 3.2 min) | $1.90 | plains with surface lava: `get cobblestone` twice ended standing in lava at y 63, 20 hp to 0 in ~2 s each time, and going back for its things was the second death. Nothing got it out (locomotion only avoided walking in). Then a good run: walled in underground all night, 8 raw iron, iron pickaxe and sword in leg 3. `...06-02-56-684Z.json`, `...06-13-02-429Z.json`, `...06-23-03-132Z.json` |
| 1600296208968215 (seed 16) | 7ccd411 | **yes** (dawn at 20 min) | no: iron pickaxe at 12.9 min (night), enclosed **0%** (walls test 73%) | 0 | $0.92 | forest: furnace, 26 coal and 140 cobblestone on day 1; mined all night up the iron search's open staircase. By the end of leg 3 the iron pickaxe was gone with no death (397 cobblestone: worn out, **Hypothesis**); 12 hp for all 30 minutes. `...06-03-16-696Z.json`, `...06-13-23-408Z.json`, `...06-23-24-206Z.json` |

**Measured at 7ccd411:** stage 1 on 2/3, stages 1-2 on **0/3**, so >= 3/5 was out of reach at this code state and seeds 17-18 were not run on it. Under the old walls test, seeds 14 and 16 would have passed stage 2: the open staircase is exactly what the enclosed rule was brought in to catch.

**Fixed after** (each with a scenario):
- **Lava reflex** (b3fcd89, `locomotion/controller.ts`): in lava, whatever the task, it steers onto the nearest dry standable cell (or the last dry spot) with jump held, until it stands on dry ground. `lava_escape` 3/3 (`bench/scenarios/2026-11-28T06-33-59-921Z.json`): out of the middle of a 3x3 pool in 38-39 ticks, out of a 5x5's edge cell in 15-16 ticks, alive; before it, it stayed in the middle of the pool. Out of the lava it still burns for 15 s (1 hp a second), which nothing but water or fire resistance stops. The middle of a 5x5 pool isn't survivable from 20 hp in vanilla (about 0.8 blocks a second through lava).
- **The iron search plugs its tunnel behind it at night** (6472679, `tasks/gather.ts`): once a run, after dusk, it fills the cells of the column it just left that touch the one it stands in. `tunnel_night` (new), `mine_iron_hidden`, `tunnel_aquifer` 3/3 (`bench/scenarios/2026-11-28T06-45-57-634Z.json`).

**Seeds 17-18 at 6472679** (both fixes in; a check of them, not a counted five). Fresh random seeds, two at a time on `.local/server-dragon{,2}`.

| Seed | Code | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | Notes |
|---|---|---|---|---|---|---|
| -2116482224013152 (seed 17) | 6472679 | **yes** (dawn at 20 min) | **yes**: iron pickaxe at 28.0 min, enclosed **97%** of the night | 0 | $1.47 | stone tools on day 1; at dusk its own program dug into a hill and walled in, then it took stairs down from inside all night (158 cobblestone). Iron came late, in leg 3. Its own shelter, not the new iron-search plug. `bench/mind/session-2026-11-28T06-49-59-962Z.json`, `...07-00-07-033Z.json`, `...07-10-07-874Z.json` |
| -1442741127650807 (seed 18) | 6472679 | **yes** (dawn at 20 min) | no: enclosed 100%, but no iron pickaxe | 1 (skeleton, 3 s after dawn) | $1.06 | forest: furnace, 4 raw iron and 170 cobblestone on day 1. It walled in underground at dusk, but mobs were inside its small dark room (repeated `get away from the zombie: no_path`); 2 hp by dawn. It smelted 4 iron ingots, then waited for dawn instead of making the pickaxe; a skeleton killed it at dawn, and everything was lost. `...06-50-20-181Z.json`, `...07-00-27-176Z.json`, `...07-10-27-933Z.json` |

## Mission 8 result: not met, deferred to S7 (D1)

**Measured:** at 7ccd411, stages 1-2 on 0/3; at 6472679 (with the fixes), 1/2. Across the 17 seeds counted since the drowning fixes (2-18, five code states; shelter by the walls test up to seed 13), stage 1 on 14/17 and stages 1-2 on 3/17 (seeds 2, 6, 17). Neither code state reached 3 of 5. Mission 8 was the criterion's last mission inside Gate A, so it moves to the ROADMAP backlog as R10 (P1), to be met in S7 (D1), as the founder approved on 2026-11-28 ("defer it if needed, you're the expert").

What still stands between it and 3/5, by cause (17 seeds):
- **Night shelter that is really closed.** Open staircases (14, 16; now plugged by the iron search), open caves (mission 7), and enclosed but dark rooms where mobs spawn inside (18). The enclosed rule doesn't look at light. A player lights the room or makes it 1x2.
- **Survival reflexes for the uncommon deaths:** suffocation (14; seed 8 probably), lava (15, fixed; the burning after it isn't), drowning (fixed in mission 7), a stuck fight (fixed).
- **Iron in time:** found late or not turned into a pickaxe (17 at 28 min; 18 waited with 4 ingots), and possibly wearing one out on cobblestone (16).
- **Cost:** $0.92-1.90 a seed on Opus 5.5.

## Is it possible? (2026-11-28, the founder asked for an honest answer)

**Short answer:** stages 1-2 on 3/5 seeds, yes, very likely soon. Killing the dragon once, unattended, on an unknown seed: possible, because others have done it, but it's months of work for us, not missions. Doing it reliably (>= 3/5 seeds, at a sensible time, without hundreds of deaths): nobody has shown that as far as I could find. It's the hardest criterion in the roadmap.

- **What we have (Measured, this file):** 12 counted seeds. It survived the first night on 10/12. It made an iron pickaxe on 4 of them (2, 6, 11, 13), and on seed 8's re-run, but met both stages on only 2. Each miss had a concrete cause: drowning, a stuck fight, a ravine, iron spent on a sword first, a desert spawn, mining at night out of shelter. None was a wall the architecture can't pass. Seed 13 missed by 3% of the night.
- **What others report (Source claims, not checked by us):**
  - altoclef, a scripted bot built on Baritone, says it was "the first bot to beat Minecraft fully autonomously" (2021, https://github.com/chris2rich/altoclef).
  - Secondary coverage of an October 2026 arXiv paper says four agents on Gemini 4 Argon, using plain Mineflayer as we do, killed the dragon on a fresh random world, on Easy, with no human help. It took 27 h 14 min, with 2,783 programs written and 605 deaths (https://winbuzzer.com/2026/10/20/gemini-coding-agents-beat-minecraft-in-a-27-hour-run-xcxwbn/, https://gizmodo.com/four-ai-agents-have-slain-minecrafts-ender-dragon-2000827679).
  - So a single unattended kill is demonstrated, with Mineflayer and model-written programs: the same family as our design. Reliability and pace are not.
- **Why reliability is the hard part:** after stage 2 come diamonds, then a portal (obsidian), the Nether (lava, ghasts, finding a fortress without x-ray), blazes, ender pearls, triangulating with eyes of ender, the stronghold, then the End fight. If each of about eight stages succeeds 80% of the time, the whole run succeeds about 17% of the time (0.8^8). For >= 3/5, each stage has to be about 95% reliable. Today we're at about 1 in 6 through stage 2 alone.
- **My call:** keep it as the flagship benchmark (it's the best single test of a broadly competent player), but don't grind it inside Gate A. A8 mission 8 is the last try at stages 1-2 here. If it misses, the criterion moves to S7 (D1), as the founder approved. Iron, food, combat and the Nether get built properly in S5-S6 (B9 acquisition, B12 combat and progression). Expect the first full kill only after those slices, and treat a reliable 3/5 as an open question until the stage-by-stage numbers say otherwise.
