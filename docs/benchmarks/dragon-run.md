# The Dragon Run, stages 1-2 (ROADMAP A8)

EVALUATION "The Dragon Run": a fresh random seed it has never seen, normal survival, no privileged information, no human help. A8 asks for stages 1 (first night survived) and 2 (iron tools and a shelter) on >= 5 unknown seeds, >= 3/5.

**Command.** Each seed is a fresh world on a disposable server (never the playtest one; `--seed` refuses unless `MC_SERVER_DIR` points elsewhere), played in back-to-back 10-minute legs by the full agent (mind loop, chat, sight) on the default model (Opus 5.5), with nobody else on the server:

```
export MC_SERVER_DIR=.local/server-dragon MC_PORT=25567 MC_RCON_PORT=25577
npm run mind:session -- --minutes 10 --seed random --save          # leg 1: world day 0, 0 to ~12000 (dawn to dusk)
npm run mind:session -- --minutes 10 --continue <state dir> --save # leg 2: the first night; leg 3 when stage 2 isn't reached yet
```

No arena, no setup commands, no teleport, no time or weather changes: it starts where the world spawns it, empty-handed, at the world's own dawn; difficulty easy (the server's setting). The stages, sampled every 2 s, go to `<state dir>/dragon.json` and into each leg's summary (`dragon.stages`):
- **Stage 1, first night:** alive at the first dawn (world time 24000) with no death before it.
- **Stage 2, iron tools and a shelter:** an iron pickaxe in its inventory, and sheltered (a solid block over its head within 4, and beside its feet and head within 4 in each of the four directions: a walled-in cell, a hut, a cave room) for at least half of the first night's samples (world time 13000-23000). Walls and a roof in daytime (a mining tunnel) don't count on their own.

## Runs

| Seed | Code | Legs | Stage 1 (night) | Stage 2 (iron + shelter) | Deaths | Spend | Notes |
|---|---|---|---|---|---|---|---|
| -1590307001622091 (seed 1, development run) | 0db2c1b (leg 1 dirty: the shelter rule changed after it) | 2 | no | no | 1 (drowned at dusk, leg 2) | $1.06 | leg 1: stone tools, 145 cobblestone, coal, 20 hp, then tunnelled for iron. Leg 2 began in its tunnel, which had opened into a roofed aquifer: it drowned 34 s in. Causes, fixed at c25ebe4: mineflayer set our air from nearby fish (so the reflex went late), the reflex floated up from above the pocket, and the tunnel let the water in. Before the fixes, so not one of the five. `bench/mind/session-2026-11-27T22-16-46-391Z.json`, `...22-27-32-556Z.json` |
