# Uncommon-mechanics brief (gap-finding set, ROADMAP A11 "Uncommon mechanics")

The prompt the `uncommon` set (`scripts/noskill/uncommon.jsonl`) was written to. It is a gap-finding
set, not a scoring set for "no skill needed" (that one is `BRIEF.md`): its first-run score is recorded,
and its misses that trace to the interface are fixed in shared code.

## What the writer sees
Only this file and the description of the agent's `act` tool and its steps (the text the model is
given, dumped from `adapter/src/chat/tools.ts` `PLAN_TOOL`). Not the source, not earlier sets, not
the results.

## The brief
Write 12 chat requests that a player would type to an AI teammate standing near them, each needing a
mechanic outside everyday play. Each must need a `run` program: no other step (follow, come, goto,
eat, report, get, give, store, take, set_role, set_mode) can do it alone. Cover these, about one or
two each, all twelve different:
1. redstone (dust, a lever or button, a lamp, a repeater's delay, a comparator's mode, a piston, an observer)
2. a nether portal (build the frame and light it)
3. throwables (snowball, egg, ender pearl, splash potion)
4. crossbow and trident
5. buckets (water, lava, powder snow, a fish in a bucket, milk)
6. rockets while gliding on an elytra
7. a totem of undying
8. horse armour (or a saddle) through the horse's own inventory

Write them the way players type: casual and short, referring to things by what they look like or
where they are. At most a quarter may have two parts. None may need waiting longer than one in-game
day, nor a trip to another dimension. Each must be judgeable from world state (blocks, block states,
container contents, entities and their data, the AI's inventory, equipment and position) when the
agent is idle afterwards.

## Output: one JSON object per line
```
{"id": "snake_case_id", "line": "what the player types", "later": null or {"afterS": 10, "line": "..."},
 "scene": {"time": 1000, "difficulty": "peaceful", "weather": "clear",
           "ai": {"pos": [0,1,0], "yaw": 180, "inventory": {"slot0": "item_id xN", ...}, "offhand": null, "selected": 0},
           "speaker": {"pos": [0,1,3], "yaw": 180},
           "blocks": [{"pos": [x,y,z], "block": "block_id[state=value,...]"}],
           "entities": [{"type": "entity_id", "pos": [x,y,z], "nbt": "{...}"}]},
 "success": "the exact world-state check, including what must stay unchanged",
 "why_no_skill": "why no step other than run does it"}
```
Scene rules: a flat open grass field; positions are relative to it, with the ground surface at y=1
(blocks at y=0 are the dirt floor, y=-1 is free to replace), x and z within -20..20, and blocks may
be built up to y=20 (a tower to jump from). The AI player ("GMI_Alpha") stands at `ai.pos` facing `ai.yaw`
(Minecraft degrees: 180 north, 0 south, 90 west, -90 east); the speaker ("Tester") at `speaker.pos`.
Everything the request needs must be in the scene: items in the AI's hotbar (`slot0`-`slot8`, and the
off-hand), with item components where they matter (`minecraft:firework_rocket[fireworks={flight_duration:1}]`),
blocks with full block states, entities with NBT (`NoAI:1b` and `PersistenceRequired:1b` keep mobs in
place; `Tags:["target"]` / `["other"]` tell look-alikes apart; a tamed horse needs `Tame:1b`). Include
a plausible distractor where the line names one thing among several. Time 0-24000 (it does not advance
unless the line needs it). Vanilla Java 1.21.11 ids and states only.
