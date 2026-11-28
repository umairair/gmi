# Team task (A7 "first team task")

`npm run team -- --agents 1|2 [--kill-after 90] --save-summary` on the `lumberyard` arena (20 five-log trees, a stone mound, an empty chest; agents start empty-handed at fixed spots; Human style; done is the chest's contents read over RCON). Request: 64 logs and 32 cobblestone into the chest, split by the deterministic coordinator (`adapter/src/team/coordinator.ts`). Clash: a tree trunk or rock face (within 1 block) mined by both agents within 20 s. `sharedTrees`: a tree both agents took logs from at any time (one left it half-cut, the other finished it later; not a clash).

## Mission 4 (2026-11-28, code at f8c575c; the later commits up to b832835 only add `bench/` and docs, so the `dirty` flag on some runs is the previous run's untracked summary)

| Agents | Run (`bench/team/`) | Time (s) | Chest logs / cobble | Clashes | Shared trees | Blocks mined |
|---|---|---|---|---|---|---|
| 2 | 2026-11-28T18-41-22-707Z | 253.6 | 64 / 33 | 0 | 1 | 44 + 56 |
| 2 | 2026-11-28T18-45-45-396Z | 262.8 | 64 / 33 | 0 | 2 | 44 + 56 |
| 2 | 2026-11-28T18-50-12-498Z | 256.6 | 64 / 32 | 0 | 2 | 44 + 55 |
| 2 | 2026-11-28T18-54-33-815Z | 253.5 | 64 / 32 | 0 | 1 | 44 + 55 |
| 2 | 2026-11-28T18-58-51-515Z | 258.6 | 64 / 32 | 0 | 3 | 44 + 55 |
| 1 | 2026-11-28T19-03-35-010Z | 480.2 | 64 / 32 | – | – | 99 |
| 1 | 2026-11-28T19-11-38-323Z | 492.5 | 64 / 32 | – | – | 99 |
| 1 | 2026-11-28T19-19-53-911Z | 463.9 | 64 / 32 | – | – | 99 |
| 1 | 2026-11-28T19-27-40-899Z | 476.0 | 64 / 32 | – | – | 99 |
| 1 | 2026-11-28T19-35-40-061Z | 499.9 | 64 / 32 | – | – | 99 |
| 2, kill at 90 s | 2026-11-28T19-52-39-931Z | 438.0 | 64 / 32 | 0 | 1 | 82 + 26 |
| 2, kill at 90 s | 2026-11-28T20-00-06-691Z | 441.5 | 64 / 32 | 0 | 1 | 82 + 24 |

**Medians:** one agent 480.2 s, two agents 256.6 s: **1.87x** (bar 1.5x). The range doesn't overlap: the slowest pair (262.8 s) is 1.77x the fastest single run (463.9 s). Every run passed and filled the chest. No duplicated work: two agents mined 99-100 blocks in total against one agent's 99, and delivered 0-1 cobblestone over the request. In the two-agent runs `GMI_Team1` delivered 44 logs and `GMI_Team2` 20 logs and all 32 cobblestone. Kill runs: `GMI_Team2` was killed in game and disconnected at 90 s without releasing its claim. Its 8-cobblestone claim lapsed after the 15 s lease and `GMI_Team1` finished the delivery (both runs, plus mission 3's 443.6 s, `2026-11-28T18-23-17-786Z`).

Mission 3 (one pair, artifacts and `bench/team/2026-11-28T18-19-06-627Z.json`, `...18-30-49-524Z.json`): 242.9 s vs 493.6 s.

Limits: one arena, one start, two agents, flat plains, no mobs, daytime; the request is submitted by the harness, not chat; one process, in-memory coordinator.
