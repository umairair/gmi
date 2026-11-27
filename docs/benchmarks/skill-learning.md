# Learning: skills and lessons, first time vs repeat (ROADMAP A11 "Skill learning", "Experience")

`npm run noskill -- --set holdout7 --repeat --demote milk_the_cow_bucket --save --case torch_on_fence_by_chest,cobble_pillar_on_red_wool,milk_the_cow_bucket,open_iron_door_lever,stonecutter_stone_stairs,saddle_pig_by_fence,bonemeal_wheat_full`
(second server while anyone is on the main one; about 6 minutes, under a cent on Haiku 5.5). Each case runs in a freshly built scene with the agent's skill library emptied (time 1), then again with what it learned (time 2). "Learned": the model's program ended with its own `check` met (`adapter/src/learn/library.ts`). Output tokens include the model's adaptive thinking; answer = line to plan.

## 2026-11-27, 7e88bd4: `bench/noskill/2026-11-27T14-44-24-087Z-holdout7.json` (Measured)
| case | 1st: passed, tokens, answer ms, done s | repeat: skill used, passed, tokens, answer ms, done s |
|---|---|---|
| bonemeal_wheat_full | yes, 681, 3632, 9.9 | yes, yes, 347, 2012, 8.3 |
| torch_on_fence_by_chest | yes, 456, 2622, 3.8 | yes, yes, 349, 2133, 3.3 |
| cobble_pillar_on_red_wool | yes, 541, 2840, 6.1 | yes, yes, 249, 1633, 4.9 |
| milk_the_cow_bucket | yes, 298, 1572, 3.0 | yes, yes, 183, 1133, 2.6 |
| saddle_pig_by_fence | yes, 450, 2311, 3.5 | yes, **no**, 592 (2 calls), 1512, - |
| open_iron_door_lever | yes, 528, 2699, 4.2 | yes, yes, 196, 1199, 2.7 |
| stonecutter_stone_stairs | yes, 486, 2442, 4.7 | yes, yes, 364, 1966, 4.2 |

All 7 first times passed and were learned (the model gave a check every time); all 7 repeats used the skill, 6 passed. Medians, first -> repeat: output tokens 486 -> 347 (-29%), answer 2622 -> 1633 ms (-38%; lower in 7 of 7), line to done 4.2 -> 3.3 s.

**Demotion** (same run, `milk_the_cow_bucket` times 3-5): on times 3 and 4 every mob is removed once the plan arrives, so the skill fails (`target_not_seen`) where the model couldn't see why; after the second failure in a row it is demoted (`skill_demoted`); on time 5 it is not offered, the model writes a fresh program, and that program becomes version 2 (`skill_learned`, replaced: demoted).

Earlier runs: `bench/noskill/2026-11-27T14-29-37-433Z-holdout7.json` (f0b9a17: 4 learned, 4/4 repeats used the skill and passed; tokens 400 -> 286, answer 2044 -> 1414 ms) and `2026-11-27T14-38-50-634Z` (b40fe20, run alongside a chat eval so marked dirty: 2 learned; the model gave checks in fewer programs before the grammar said "always").

**Limits:** a skill is learned only when the model writes a check, and a weak check teaches a weak skill (a stonecutter check of `has stone_stairs 1` was met by one stair once); retrieval is shared words, so a request phrased with none of the skill's words won't see it; entity targets are re-resolved to the nearest of the type, not "the pig by the fence"; the saddle repeat failed 2 times in 3 (the pig is saddled but the saddle stays in the client's inventory, so the check fails and the replan mounts the pig; not investigated). Most repeat tokens are the model's thinking, not the step.

## Lessons (A11 "Experience"), 2026-11-27, d1756a0 + runner fix (2f97861)
`npm run noskill -- --set lessons --repeat --save`, three runs: `bench/noskill/2026-11-27T14-56-35-437Z-lessons.json`, `14-57-00-582Z`, `14-57-24-628Z` (Measured). Scene `wheat_in_a_chest`: two chests, the nearer one with a stone block on its lid (in sight, `next_to: stone`, but nothing says it won't open); "put your wheat in a chest". A first try at the blocked chest fails the case at once.

| run | first time | repeat (lesson shown: "store wheat in the chest failed: lid_blocked_by_stone at its open step (3030 141 3116)") |
|---|---|---|
| 14-56-35 | store at the blocked chest: failed | goto then store at the free chest: passed (12 stored) |
| 14-57-00 | store at the blocked chest: failed | goto then store at the free chest: passed |
| 14-57-24 | store at the blocked chest: failed | store at the free chest: passed |

3/3 the lesson changed the decision. (Three earlier runs were discarded: a replan still in flight from the first time stored the wheat during the repeat's scene; the runner now waits for it and stops it.) Every mind decision is logged too: the mind probe `bench/mind/probe-2026-11-27T14-58-14-176Z.json` (`experience`): 11/11 decisions in `experience.jsonl` with their observation, 5/5 started tasks with their outcome joined.
