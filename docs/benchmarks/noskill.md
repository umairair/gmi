# No skill needed (ROADMAP A11 P0)

Requests no chat skill covers, said in chat to the full agent on the live model (Haiku 5.5 to set 9; set 10 on Opus 5.5, the default since 2026-11-27, and on Haiku 5.5; mind loop
off) in the field arena, judged from world state. `npm run noskill -- --set <set> [--case ids] [--save]`
(`scripts/noskill/run.ts`; use the second server while anyone is on the main one). Each set's lines,
scenes and success checks are in `scripts/noskill/<set>.jsonl`. They were written by a separate agent
that saw only the `run` tool's description, never `act/program.ts`, and each set was committed before
its first run. **A set's first run is its score**. After that the set is tuned on: failures were fixed
in the primitives, perception or validator, never with per-request skills or per-request prompt
lines. About $0.0035 per 12-request run.

| Set | Run | Commit | Result | Note |
|---|---|---|---|---|
| requests (set 1) | first runs, not saved | 9046fe5 + fixes | 0/6, 3/6, 3/6, 2/6 (halves) | baseline 0/6: blocks other than containers invisible, op steps rejected |
| requests | `bench/noskill/2026-11-27T10-10-32-395Z.json` | 625cb5d | 7/12 | tuned |
| requests | `bench/noskill/2026-11-27T10-20-02-840Z.json` | d8fc496 | 9/12 | tuned; breed then fixed alone (5097284) |
| **holdout2** | `bench/noskill/2026-11-27T10-27-13-439Z-holdout2.json` | 1e7435e | **6/12 (first run, scored)** | furnace slots, chest by a landmark, drops not picked up, spider, chat cue re-sent to the model, shovel |
| holdout2 | `bench/noskill/2026-11-27T10-32-56-002Z-holdout2.json` | 57e3115 | 9/12 | tuned |
| holdout2 | `bench/noskill/2026-11-27T10-39-59-407Z-holdout2.json` | 739cd0c (dirty: runner only) | 9/12 | tuned; gate and shovel then passed alone (18743c2) |
| **holdout3** | `bench/noskill/2026-11-27T10-49-24-645Z-holdout3.json` | 34b9461 | **8/12 as scored; 9/12 with the note check fixed** | the note block reached note 5 (pass); the check compared the string "5" with a number. Failed: "the post behind you" (didn't know its own facing), leash (a soft-item bug), the smoker (scene bug: never cooked; the model also declined) |
| holdout3 | case reruns, not saved | 03f1730-d38e392 | lantern, leash, note pass; smoker fails | smoker: the model waits for 1 cooked beef, not 3 |
| requests, holdout2 | case reruns, not saved | 701df51 | pillar_on_red_wool, kill_spider_by_chest pass | new `pillar` and `kill` steps; the chest 19 blocks off had been invisible (mineflayer `findBlocks` skips diagonal chunk sections) and the reflex no longer hits a daylight spider |
| **holdout4** | `bench/noskill/2026-11-27T11-24-21-735Z-holdout4.json` | a797700 | **6/12 (first run, scored)** | armour stand (no interact-at), swap (stood in the cell it placed into), chest branch (model timeout at 4 s, keyword fallback), stone beside obsidian (plain blocks invisible), bonemeal (`times: 3`, not until grown), husk then door (`close{pos}` rejected) |
| holdout4 | `bench/noskill/2026-11-27T11-31-29-427Z-holdout4.json` | 8ce4171 (dirty) | 10/12 | tuned; misses: item frame named by position (fixed in 8783d25, then passed alone), chest branch (malformed JSON from the model: noise) |
| holdout3 | `bench/noskill/2026-11-27T11-34-52-982Z-holdout3.json` | 8783d25 (dirty) | 9/12 | regression check: emerald bricks (a 2-block `goto` stalled 86 s; passed 2/2 alone; walks now time out by distance), lantern (model asked which post), smoker (as before) |
| **holdout5** | `bench/noskill/2026-11-27T12-32-11-433Z-holdout5.json` | f9eead5 (dirty: runner) | **4/12 (first run, scored)** | 2 were check bugs: the brew was judged 3 s after the stand was loaded (a brew takes 20 s), the netherite pickaxe from the client's stale view (a rerun showed the server had it); the rest gaps: no stonecutter recipe picked (the empty output click "succeeded"), loom pattern by an index the model can't know, villager job and cat coat not perceived, a minecart `place`d as a block, the cast landed on grass |
| holdout5 | `bench/noskill/2026-11-27T12-51-15-526Z-holdout5.json` | 6c2ee50 (dirty: docs) | 12/12 | tuned |
| holdout4 | `bench/noskill/2026-11-27T12-54-20-524Z-holdout4.json` | 6c2ee50 (dirty: docs) | 11/12 | regression check; the wool swap's place was refused once right after the mine (passed 2/2 alone) |
| holdout4 | `bench/noskill/2026-11-27T13-07-08-193Z-holdout4.json` | 3397fc0 | 11/12 | with the replan (no program failed, so none ran); miss: the chest-or-gold line got no answer (the model's thinking hit max_tokens; such a line now falls back to the keyword guess or says it lost track) |
| **holdout6 (scoring)** | `bench/noskill/2026-11-27T13-19-15-188Z-holdout6.json` | c431839 | **11/20 (first run, scored; 12/20 with its check bug fixed)** | first set written blind to `scripts/noskill/BRIEF.md` (20 everyday requests). Misses: terrain not perceived (till by the water, fill the hole, boat "other end"), ripe wheat not told from unripe (crops capped at 2 listed), `store` refused a dispenser, 3 bottles `put` in one brewing slot (1 went in), an empty model answer (max_tokens), a program refused for a `label` nested in it; check bug: furnace fuel (its success line says both 1-5 left and "1 to 6 moved") |
| holdout6 | `bench/noskill/2026-11-27T13-37-22-483Z-holdout6.json` | 12d256e | 18/20 | tuned (ground perception, boat goto, any container and "everything" for store/take, `slot_full`, replan on refused steps); misses: filling a 2-deep hole (`not_in_sight` placing into its bottom layer, 3 attempts), bonemeal used once (the sapling needs several: model judgement). Perception p50 ~14 ms with the ground scan |
| **holdout7 (scoring)** | `bench/noskill/2026-11-27T13-57-14-495Z-holdout7.json` | 3f03caa | **13/20 (first run, scored)** | second set blind to the brief (445ae43; scenes checked with `--dry` first). Misses: an empty model answer (1024 output tokens cut off an 8-cell till-and-plant program), a chest minecart (interact opened no window), `store` refused a chiseled bookshelf with no replan, smoker (no fuel put, then the replan asked for beef it had already loaded: container contents not perceived), a 2x2 wall gap (only 2 cobblestone of the wall listed: half filled), `open` on an already-open trapdoor (a no-op "done"), a minecart mounted but never pushed |
| holdout7 | `bench/noskill/2026-11-27T14-06-16-948Z-holdout7.json` | 3f03caa (dirty: e712240's fixes, with a cube scan later replaced by a flood fill) | 5/7 of the misses | tuned (2048 tokens, replan on a non-container store, entity container windows, minecart goto, `already_open`, structure extent); misses: tilling at the wrong y (one below the grass; its replan timed out at 7 s), the chiseled bookshelf (`open` then `put`; a book goes in by using it on a face slot, which needs a cursor-aimed use: logged). The wall and fence cases 2/2 after the flood fill (artifacts only) |
| **holdout8 (scoring)** | `bench/noskill/2026-11-27T15-46-13-566Z-holdout8.json` | c760fa7 | **13/20 (first run, scored; 14/20 with its scene bug fixed)** | third set blind to the brief (82e8b56, `--dry` first). Misses: seeds refused `would_place_in_self` while it stood on the crop cell; the wrong one of two furnaces (shift-clicked the chicken out; contents unknown); a 1x2 hole in a wall (the fill didn't join the wall across it: only the top filled); wool sheared but left on the ground; stonecutter output clicked at slot 2 (it is 1); a minecart pushed backwards (stale yaw: mineflayer doesn't send it while riding) and its rider's position never updated; scene bug: the writer's gravel at y=0 fell (the field is one grass layer over air), so the floor case failed with the floor right |
| holdout8 | `bench/noskill/2026-11-27T15-59-18-013Z-holdout8.json` | 09220a5 | 20/20 | tuned (non-colliding blocks in our own cell, shearing collects, minecart aim and rider position, wall bridging, window contents in failures, store/take at a furnace, furnace withdraw by slot) |
| holdout7 | `bench/noskill/2026-11-27T16-05-44-915Z-holdout7.json`, `...16-19-09-208Z-holdout7.json` | 09220a5, 5baef27 (dirty: docs) | 13/20, 13/20 | regression checks after set 8's fixes; the misses differ between the two runs (only the bookshelf and the ladder fail both): model variance. Fixed after the first: the 2x2 gap (bridging two cells), model refusals from false game facts (horse leads, stonecutter stairs), a smoker replan not knowing it had loaded it (remembered contents); each then passed in case reruns (artifacts only). Still open: the ladder (it aims at a ladder or mid-air cell; 1 of 3 reruns passed) |
| night (check set, not blind) | `bench/noskill/2026-11-27T16-44-38-713Z-night.json` | 45cd0db (dirty: this change) | 3/3 | S4 play-session findings: a night shelter where it stands (open ground with a poppy in a side cell; beside rock with some cells already stone, dirt only) via the new `enclose` step, and "thanks!" after a give (no second give, no denial; chat now sees `done_recently`). First run 2/3: the roof went in its head while it was still in the air from placing the roof's support (it now lands first); then 3/3 three times (two runs in artifacts only) |
| night | `bench/noskill/2026-11-27T17-01-02-869Z-night.json` | e972f4a (dirty: enclose second pass, report wording, mind prompt) | 3/3 | regression check after the second-pass change |
| **holdout9 (scoring)** | `bench/noskill/2026-11-27T17-18-41-697Z-holdout9.json` | 4a168b8 | **11/20 (first run, scored)** | fourth set blind to the brief (a95f457; two exact duplicates of earlier lines replaced by the writer; `--dry` first). Misses: seeds placed at the farmland's own cell (`occupied`), then the replan misread which wheat was ripe; bone meal used once per carrot (age 3-4 of 7); smoker loaded with no fuel and withdrawn without opening; campfire given one salmon and not waited on; blast furnace loaded but never emptied (the writer wants the ingots in hand); the second log post of "a wall between those two logs" never shown (perception listed both logs of the nearer post); stonecutter stairs made but its `has` check failed (inventory view stale while the window was open), then the replan gave them away; "upgrade my diamond sword" answered "send me your sword" (it carried it); the island in a pond not shown (it mounted and asked which way). Harness defect: chat history, `done_recently` and remembered container contents leaked between cases (a stonecutter "held" the previous case's porkchops; "correction: the rail grab failed") |
| holdout9 | `artifacts/noskill/2026-11-27T17-29-59-801Z-holdout9.json` (not saved) | aa635fe's changes (dirty) | 9/9 of the misses | tuned: per-case `forget`, contents keyed by block, one block per separate structure, pond islands, seeds at the soil go above, `fuel` step and store fuels a furnace, cooking/campfire/bone-meal lines, block states in conds, "my X" means what you carry; smithing then retested (check resync after a window: mineflayer's 1.21 smithing window is off by one) |
| holdout9 | `bench/noskill/2026-11-27T17-36-29-349Z-holdout9.json` | 4a168b8 (dirty: aa635fe less the bracket repair) | 18/20 | full tuned rerun; misses: a seed placement refused right after tilling ("the block is still air", passed on the first run: a transient), the upgraded sword handed back to the speaker (2 of 3 runs; a fair reading of "my sword", the writer's check wants it kept) |
| **holdout10 (scoring), Opus 5.5** | `bench/noskill/2026-11-27T18-32-27-970Z-holdout10.json` | e2c40fc | **19/20 (first run, scored)** | fifth set blind to the brief (written and committed before its run; four exact duplicates of earlier lines replaced by the writer; `--dry` 20/20 unmet first). First set on the stronger default model, $0.26. Miss: the second chest of "put another chest next to that one so its a double" placed behind the first (chests join only beside the front); fixed after (perception names the joining cells, 75e1d30), the case 3/3 |
| **holdout10 (scoring), Haiku 5.5** | `bench/noskill/2026-11-27T18-39-10-368Z-holdout10.json` | e2c40fc | **19/20 (first run, scored)** | the same set at the same commit, $0.01. Miss: the plank floor over a 3x3 coarse dirt patch timed out (it passed on Opus) |
| holdout10, Opus 5.5 | `bench/noskill/2026-11-27T18-47-11-827Z-holdout10.json` | e2c40fc | 18/20 | full rerun for variance: the double chest again (behind it), and a second red stripe on the banner (it used both dyes) |
| holdout8 | `bench/noskill/2026-11-27T17-43-14-898Z-holdout8.json` | same | 16/20 | regression check: two misses began with a stringified step list carrying a stray `}` (now repaired, then validated), the pen gate left open and both trapdoors closed (model); the 4 misses then passed in a case rerun after the repair (`artifacts/noskill/2026-11-27T17-50-16-455Z-holdout8.json`) |
| night | `bench/noskill/2026-11-27T17-51-26-954Z-night.json` | aa635fe (dirty: none of code) | 3/3 | regression check |

**Status (not met):** the criterion is >= 8/10 (80%). The blind first runs give 50% (holdout2),
75% (holdout3, with its check fixed), 50% (holdout4) and 33% (holdout5; at most 50% with its two
check bugs fixed). Tuned reruns reach 75-100%. Each set's first-run failures have been missing
primitives, perception or execution gaps (fixed in general code) and check bugs, rarely the model's
judgement; the blind first-run rate has not risen.

**Reassessment (2026-11-27, after set 5):** the writer of each set is told to make it clearly
different from every earlier line, so each set deliberately probes ground nothing was tested on:
it measures how many gaps are left in new territory, not how often a request a player actually
makes succeeds. Both are worth knowing, so from set 6 on:
- **Scoring sets** (the criterion): 20 requests per set, written blind to one fixed brief of
  everyday survival play (the same brief for every scoring set; only exact duplicates of earlier
  lines are excluded), first run scored, checks reviewed before the run. Met at >= 80%.
- **Gap-finding sets** (like sets 1-5): still written to avoid earlier lines, reported here, not the score.
- **Model side:** a failed program is replanned once with its failure reason, the failing step and
  a fresh view, as a player who sees an attempt fail tries another way (a step that does nothing now
  fails, e.g. `slot_empty`, so the replan has something to go on). Implemented 7addaa7; verified
  with a scripted model in `npm run smoke` (`replan_once`); not yet seen on a live failure.
**Fifth scoring set (set 10, 2026-11-27): 19/20 = 95% first run on Opus 5.5 and 19/20 on Haiku 5.5** at the same commit, over the 80% bar on both (an Opus rerun 18/20). The planner was not the lever here: Haiku matched Opus once the gaps sets 6-9 found were fixed in general code. Caveat: an everyday brief keeps returning to the same ground (campfire, smoker, chest minecart, lead, loom, boat and minecart all came up in set 9), so this set measures everyday requests, as the protocol intends, more than new territory; one set at 95% after four at 55-65%. Remaining misses: where a second chest joins a first (fixed), a plank floor timeout (Haiku), a banner striped twice (Opus).
**Fourth scoring set (set 9, 2026-11-27): 11/20 = 55% first run**, down from 65% on sets 7 and 8 and
under the 80% bar; 18/20 tuned. The fixes from sets 6-8 did not carry it: of its nine misses about
seven were new general gaps (perception of a second structure and of an island, seeds at the soil,
a stale inventory view in a window, the smithing window model, game mechanics the model didn't
apply: fuel, waiting for a cook, a campfire, repeating bone meal) and two were the model's reading
("my sword"; a misread ripe crop). Part of the drop is a harness defect found here: context leaked
between cases (fixed: `forget` per case). Across four scoring sets the first-run rate is flat at
55-65% while each set still finds 4-7 general gaps, so the remaining distance is the long tail of
game mechanics a small model doesn't apply unprompted, not a few missing primitives.
**Third scoring set (set 8, 2026-11-27): 13/20 = 65% first run** (70% with its scene bug fixed),
level with set 7 and under the 80% bar; 20/20 tuned. Its six real misses were all interface or
perception gaps in general code (none the model's judgement), each fixed and passed. Run-to-run
variance on Haiku 5.5 is about +-3 in 20: set 7, tuned to 18/20 counting reruns, scored 13/20 on two
full reruns with different misses (the y of a crop, an omitted deposit or goto, refusals from
false game facts, a short wait). So the first-run score now sits about where the model's own
noise leaves it: each set still finds 4-6 general gaps, and 2-4 misses in 20 are the model's.
**Second scoring set (set 7, 2026-11-27): 13/20 = 65% first run** (no check bugs found), up from
55% but under the 80% bar; 18/20 counting the tuned reruns. Its misses: two interface gaps (entity
containers, minecart pushing), three cases of the model's view or output being short (structure extent,
token cut-off, container contents), and two model mistakes that a step failing would have caught (`open` vs `close`, no fuel).
**First scoring set (set 6, 2026-11-27): 11/20 = 55% first run** (60% with its check bug fixed),
under the 80% bar; 18/20 tuned. Its misses were mostly perception (the ground) and interface gaps,
now fixed in general code; the next scoring set (7) measures whether the fixes generalise.
Open across the sets: placing into the bottom of a hole (`not_in_sight`); furnaces (waits for 1 of 3;
forgets fuel; what it loaded is now remembered and shown, 5baef27); getting onto a tower by its ladder; model
noise (malformed step JSON, now replanned once; a clarifying question instead of acting; an off-by-one
y; a replan timing out at 7 s; thinking cut off, now at 2048 tokens); single-try actions that need
repeating (bonemeal; set 7 passed it); the chiseled bookshelf (needs a cursor-aimed use on a face slot).

## Adapting mid-plan (`--set adapt`, ROADMAP A11 "Adapts mid-plan")
Five scripted disruptions under a request that is already running (`disrupt` in `scripts/noskill/run.ts`; the scenes are ours, not blind). A case passes when the request still gets done and the change was met with a logged reason: an `adapt` decision (keep, change or drop, with why, from `gateway.adapt`) or, for a vanished target, the failed step's replan.

| Run | Commit | Model | Result | Note |
|---|---|---|---|---|
| first run, not saved | 3a3daf7 minus fixes | Opus 5.5 | 3/5 | hurt never asked (health read before its update arrived); "i only see one stone block there" (line of sight tried only face centres; a row seen along itself showed one block) |
| `bench/noskill/2026-11-27T20-48-48-970Z-adapt.json` | 3a3daf7 | Opus 5.5 | **5/5** | keeps for a husk 12 m off, dusk, hurt to 7/20; change for the broken pickaxe (crafted one, finished); the gold block's replan mined the other one |
| `bench/noskill/2026-11-27T20-51-55-221Z-adapt.json` | 3a3daf7 | Haiku 5.5 | 3/5 | its three decisions passed; both misses were first plans without the mining step (goto then give; give only) |

## Uncommon mechanics (`--set uncommon`, ROADMAP A11 "Uncommon mechanics")
12 requests written blind to `scripts/noskill/BRIEF-uncommon.md` (gap-finding, not a no-skill scoring set) by an agent that saw only the brief and the `act` tool text, committed before its first run (1e5780c); scenes automated in `run.ts` (9822cd1; water in a stone shell, the field being one grass layer over air). Run in two halves of 6 (the ~10-minute cap). Opus 5.5.

| Run | Commit | Result | Note |
|---|---|---|---|
| **first run** `bench/noskill/2026-11-27T21-02-22-675Z-uncommon.json` + `...21-04-37-676Z-uncommon.json` | 9822cd1 | **5/12 (first run, scored)** | passed: repeater delay, lever-dust-lamp, lava into the cauldron, totem to the off-hand, horse saddle and armour. Misses: portal (the model call timed out at 7 s), pearl (aimed at the tower's side: its height wasn't perceived, the camera was still turning when it threw), splash (the bot splashed itself), crossbow (a check bug: it was loaded), trident (no allowance for drop), axolotl (couldn't tell pink, no way to look again on arrival), elytra (raw jump didn't open the wings; the replan's equip of the worn elytra failed) |
| 7 misses rerun `...21-11-06-732Z-uncommon.json` | 673794d | 2/7 | portal and crossbow pass |
| **tuned** `...21-22-05-928Z-uncommon.json` + `...21-24-01-531Z-uncommon.json` | 1f9bede | **8/12** | trident passes too. Open: pearl (the low arc from under the cap hits its edge; a lob or a step back would do), splash (the bot still splashed itself at 5 blocks: cause not found in three tries), axolotl (the empty bucket, not the water bucket; and the look-again note was refused by the words-only rule, since loosened, 92c8e33), elytra (the click-settle wait made the mid-jump rocket fire after landing back on the tower) |
| splash and elytra `...21-30-42-218Z-uncommon.json`, `...21-34-28-062Z`, `...21-38-30-116Z`, `...21-41-22-968Z` | 4aa5b46 | 0/2 (still 8/12) | elytra: with no camera wait in the air the mid-jump rocket fires and the bot reaches the platform, then dies on landing (server: "fell from a high place", a steep dive after a rocket straight up: piloting); its next try overshot onto the ground. Splash: the potion breaks on the pig's block every time (world event 2002 logged), so the aim was right; the bot stood inside the 4-block splash. A throw that comes down near its thrower is now refused with where to stand (about 6 blocks): self-splash went 916 ticks (approach 4) to 77 ticks (approach 6, stopped at 5.5). Left: `approach` stops ~0.5 inside the asked distance, and the self-safe window is about 6 to 6.3 blocks |

Interface fixes from it, all in shared code: thrown and shot things aim over the target for the drop (`launchPitch`); a click or release under a new look waits for the camera; raised terrain columns show by their top and are seen by any part; axolotl, parrot and llama variants named; jump in the air with an elytra opens the wings; equip of what is worn is a no-op; chat timeout 15 s; `fail{}` reasons as plain text, advertised as how to look again; tool notes on splash radius and pearl landing.
