# No-skill scoring brief (fixed from set 6 on)

The one brief every **scoring** set of the A11 "no skill needed" criterion is written to
(`docs/benchmarks/noskill.md`, ROADMAP "Criteria changes" 2026-11-27). Do not edit it between scoring
sets: a changed brief makes the scores incomparable. Gap-finding sets (1-5) had their own prompt.

## What the writer sees
Only this file and the description of the agent's `act` tool and its steps (the text the model is
given, dumped from `adapter/src/chat/tools.ts` `PLAN_TOOL` and `TOOL_DEFS`). Not the source, not
earlier sets, not the results. Lines that exactly duplicate an earlier set's line are replaced
afterwards.

## The brief
Write 20 chat requests that a player in an ordinary vanilla survival game would plausibly type to an
AI teammate standing near them, of the kind you would expect to see every play session, not
puzzles. Each must need a `run` program: no other step (follow, come, goto, eat, report, get, give,
store, take, set_role, set_mode) can do it alone. Spread them over everyday play, about two or three
each from:
1. farming (till, plant, harvest, bonemeal, replant)
2. storage and sorting (a particular chest or barrel, moving items between containers)
3. smelting and cooking (furnace, smoker, blast furnace, fuel)
4. building small things (a wall, a pillar, a floor, a torch or block in a place)
5. animals (breed, feed, shear, milk, lead, name, saddle, ride)
6. doors, gates, trapdoors, buttons, levers and pressure plates
7. workstations (crafting table, stonecutter, loom, anvil, grindstone, smithing table, brewing, enchanting)
8. getting around (a boat, a minecart, a ladder or a jump, a place described by what is there)

Write them the way players type: casual, short, sometimes vague about counts, referring to things by
what they look like or where they are ("the chest by the furnace", "that cow", "on my left"). At
most a quarter may have two parts ("x then y"); none may need waiting longer than one in-game day.
Each must be judgeable from world state (blocks, block states, container contents, entities and
their data, the AI's inventory and position) when the agent is idle afterwards.

## Output: one JSON object per line
```
{"id": "snake_case_id", "line": "what the player types", "later": null or {"afterS": 10, "line": "..."},
 "scene": {"time": 1000, "difficulty": "peaceful",
           "ai": {"pos": [0,1,0], "yaw": 180, "inventory": {"slot0": "item_id xN", ...}, "selected": 0},
           "speaker": {"pos": [0,1,3], "yaw": 180},
           "blocks": [{"pos": [x,y,z], "block": "block_id[state=value,...]"}],
           "entities": [{"type": "entity_id", "pos": [x,y,z], "nbt": "{...}"}]},
 "success": "the exact world-state check, including what must stay unchanged",
 "why_no_skill": "why no step other than run does it"}
```
Scene rules: a flat open grass field; positions are relative to it, with the ground surface at y=1
(blocks at y=0 are the dirt floor, y=-1 is free to replace), x and z within -20..20. The AI player
("GMI_Alpha") stands at `ai.pos` facing `ai.yaw` (Minecraft degrees: 180 north, 0 south, 90 west, -90 east);
the speaker ("Tester") at `speaker.pos`. Everything the request needs must be in the scene: items in
the AI's hotbar (`slot0`-`slot8`), blocks with full block states, entities with NBT (`NoAI:1b` and
`PersistenceRequired:1b` keep animals in place; tag look-alikes `Tags:["target"]` / `["other"]` so the
check can tell them apart). Include a plausible distractor where the line names one thing among
several. Time 0-24000 (it does not advance unless the line needs it). Vanilla Java 1.21.11 ids and
states only.
