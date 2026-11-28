# Perception coverage (ROADMAP A11 "Perception parity")

Every source of information a vanilla Java 1.21.11 player has, and how the model gets it. The
action side is `action-coverage.md`. Audit 2026-11-27 against `5d35bdb` and after (A8 mission 2):
what the mind sees is the `observation` in `adapter/src/mind/wire.ts`, what chat sees is the `state`
in `chat/gateway.ts` `buildRequest`; both use `act/perceive.ts` (sight), `act/senses.ts` (its body,
surroundings and what it notices), and the `inspect` tool (`act/inspect.ts`, memory in
`act/memory.ts`).

**How:** Always = in every observation (compact fields appear only when they say something);
Noticed = in the `noticed` list (the last minute, at most 8 lines); Wake = an event wakes the mind
and names it; Demand = the model asks for it (`look`, `inspect`); Program = only a program predicate
can test it; Reflex = deterministic code uses it within a tick, the model never sees it; Missing =
nobody gets it. **Source** is where a legitimate client gets it. Rows marked Excluded are left out
on purpose, with the reason.

**In-world evidence:** `npm run mind:perception` sets each newly covered row up in the field arena
(second server) and checks it reached the live model in a request. Latest: **35/35 twice** at
9282135 and 2a1a627 (`bench/mind/perception-2026-11-28T10-44-24-434Z.json`,
`bench/mind/perception-2026-11-28T10-57-05-445Z.json`, Haiku 5.5, under a cent each), with five new
rows for threats and structures asked about from a closed stone room (A9). A first run at 0270f73
(not saved) was 34/35: two zombies across an 8-block cell edge were kept as two records of one, so
sightings now merge by distance. Earlier: **30/30 at `faac6c0`** on Haiku
5.5, $0.006 (`bench/mind/perception-2026-11-27T19-53-00-482Z.json`), including raw iron fetched from
an ore it had walked 40 blocks away from (memory, not tunnelling). The four runs before it
(85e35d1-51deaa1) scored 27-29/30; every miss was traced and fixed: two interface gaps (players'
velocity is never sent, so heading came from nothing; inspecting a player by name gave no live
details), a request cancelled by a newer one wasn't remembered, and three probe-harness faults
(old drops crowding the 10 nearest entities, two over-exact checks). An earlier version, 17/17 rows
at `5d35bdb`, found the sound-name and biome-name bugs. Boundary unit tests on a real prismarine
world (`act/senses.test.ts`): behind a wall, unexplored chunks, others' inventories and health,
remembered vs seen now, sounds through walls, its own doings, a kill as one line, heading from moves.
Observation size: median 2543 JSON characters over a 10-minute `mind:session` (Haiku 5.5, 8c43d2d,
`bench/mind/session-2026-11-27T19-33-25-791Z.json`) vs 2222 before (Opus 5.5, the 18:11 session):
1.14x.

| Information | How (now) | Source | Gap |
|---|---|---|---|
| **Sight** | | | |
| Entities in line of sight (type, id, position, name, facing, baby, colour, profession, variant, crouching, held item and armour) | Always (24 blocks, 10 nearest); every one of a kind: Demand (`inspect` kind) | `bot.entities`, `entity.equipment` + ray | — |
| Notable and stand-out blocks in sight, structures' extent and gaps, what is next to what | Always (16 blocks) | world + ray | — |
| Ground near it (water, holes and depth, crops ripe, islands) | Always (10 blocks) | world + ray | — |
| A block's states (facing, open, lit, age, waterlogged...), the tool it needs | Demand (`inspect` at) | `block.getProperties()`, `harvestTools` | — |
| Rendered first-person view | Demand (`look`) | `act/sight.ts` | flat colours, no textures or light |
| Terrain beyond 16 blocks (hills, cliffs, cave mouths, a village roofline) | Demand (`look` picture; `inspect` kind finds a named block in sight up to 24) | world + ray | no structured skyline description |
| Light level, dark spots where mobs spawn | Demand (`inspect` at: block and sky light; `inspect` "dark": dark floor in sight) | `block.light`, `block.skyLight` | — |
| Others' held item, off hand and armour | Always (`holds`, `wears`); off hand: Demand (`inspect` entity) | `entity.equipment`, `entityEquip` | — |
| Others' actions: crouching, swinging, breaking a block, where they are heading | Always (crouching); Noticed ("X hit the zombie", "X is breaking stone at ..."); Demand (`inspect` entity: moving towards you / away, speed, riding) | entity height, `entitySwingArm`, `blockBreakProgressObserved`, velocity | — |
| Blocks changing in sight (placed, broken, a door opened), with who did it | Noticed (grouped: "X placed 4 oak_planks around ..."); many destroyed at once: Wake | `blockUpdate` filtered by sight, nearest player | — |
| Mob or player hurt or killed in sight, an item picked up | Noticed; a player dying in sight: Wake (urgent) | `entityHurt`, `entityDead`, `playerCollect` | — |
| Projectiles in flight | Always as entities; where they land: Reflex | `bot.entities` | the model can't act within a projectile's flight; dodging is the reflexes' |
| Particles | Excluded: what they tell (a lit furnace, an effect) comes from block states and the effects list | `particle` | revisit for potion clouds |
| Others eating | Excluded: rarely matters | `entityEat` | |
| **Sound** (vanilla subtitles: a name and a direction, heard through walls) | | | |
| Mob sounds, explosions, a creeper's hiss, mining, doors, chests, players, a zombie at the door | Noticed ("heard zombie ambient, 10 m north (out of sight)"); a creeper hiss, explosion, TNT, a player's death, a warden, a zombie breaking a door: Wake | `sound_effect`, `entity_sound_effect` packets (names fixed: minecraft-data's sound ids are protocol id + 1) | music, weather, footsteps, swimming and block-hit ticks left out; sounds of what it can see and its own doings left out |
| **Its body** | | | |
| Position, facing | Always | `bot.entity` | — |
| In water or lava | Always (`in`) | `bot.entity` | — |
| Velocity, on ground, on fire, falling | Program (`in_water`, `on_ground`) and Reflex | `bot.entity` | Excluded from the model: they change faster than a model answers; reflexes act on them |
| Hazards beside it (lava, a drop, cactus, powder snow) | Reflex | world | as above |
| **Its state** | | | |
| Health, food | Always | `bot.health`, `bot.food` | — |
| Air | Always below full | `bot.oxygenLevel` | — |
| Saturation | Excluded: a vanilla player doesn't see it (no HUD, not on F3) | `bot.foodSaturation` | |
| Inventory (item counts) | Always | `bot.inventory` | no slot layout |
| Held item, off hand, armour worn, with enchantments | Always (`held`, `off_hand`, `wearing`) | `bot.heldItem`, slots 5-8, 45; enchantment ids by the synced registry | — |
| Durability of tools and armour | Always: held and worn items under a quarter say uses left; bag tools under 10% in `worn_out` | item components | — |
| Experience level | Always when above 0 | `bot.experience` | — |
| Status effects with time left | Always | `bot.entity.effects`, `entityEffect` | — |
| Item cooldowns (ender pearl, shield after an axe) | Always while running | `set_cooldown` | attack charge stays the combat reflex's |
| **Environment** | | | |
| Time of day, time to dusk or dawn | Always ("day, dusk in 4 min") | `bot.time.timeOfDay` | moon phase Excluded: rarely matters (revisit for slimes) |
| Weather (rain, thunder) | Always when not clear | `bot.isRaining`, `bot.thunderState` | — |
| Biome | Always | block biome id by the synced `worldgen/biome` registry | — |
| Dimension | Always outside the overworld | `bot.game.dimension` | — |
| **Social** | | | |
| Chat lines | Wake, with the last 12 messages | `chat` | — |
| Players online, a player coming into view | Always / Wake | `bot.players` | — |
| What each player did with it before (asked, how it ended, hit it), where it last saw them | Demand (`inspect` with the player's name), kept per world | its own task records and senses | gifts it received aren't attributed |
| **History** | | | |
| Recent events (12), its own goal and its last ended goals, what it just did | Always | `mind/loop.ts`, `mind/goals.ts` | — |
| Skills and lessons that share words with now | Always (retrieved) | `learn/` | word overlap only |
| What a container held when it last closed it | Always (while the block stands); Demand (`inspect` at) | its own window | — |
| Resources and places it saw (ores, chests, workstations, beds, spawners, portals, obsidian, bee nests), with when and by whom | Demand (`inspect` kind, "remembered"), kept per world, forgotten when seen gone | its own sight over time (`act/memory.ts`) | — |
| Threats it saw: hostile mobs (a group, the most at once), lava, drops of 8+ at its floor's level (depth) | Demand (`inspect` "threats", a mob name, "lava", "drop", "remembered"), kept per world; lava and drops forgotten when seen gone | its own sight over time (`act/memory.ts` sightings) | mobs only aged, never forgotten; drops only at its own floor level, every 2nd column within 16 |
| Structures as wholes: village, camp (a player's base or its own), dungeon, trial chambers, stronghold, nether portal, ravine | Always (`structures_seen`, up to 5, in chat); Demand (`inspect` "structures", a name) | read from remembered blocks and sightings when asked | heuristics: a village needs its bell or villagers by beds; a wide canyon reads as drops, not a ravine |
| Where it died and why | Wake at respawn; Demand (`inspect` "deaths") | `death`, its own log | — |
| **Prediction** | | | |
| Where a mob or player is heading | Demand (`inspect` entity) | velocity | — |
| Where a projectile lands, a creeper's fuse, a fall's damage | Reflex | velocities over ticks | Excluded from the model: needed within ticks |
| **Excluded (no legitimate player has it)** | | | |
| Blocks or entities behind walls, unloaded or unexplored chunks, other players' inventories or health, mobs' health, the seed, server-side state | Excluded | — | the no-x-ray rule (`act/sight.ts`, `perceive.ts`, `inspect.ts` ray tests; `senses.test.ts`) |

## Shape (ARCHITECTURE "Full control", Perception)
Three tiers keep calls small: compact fields in every observation (held, worn, worn out, air,
effects, XP, cooldowns, weather, biome, dimension, time to dusk), what it notices (`noticed`, with
the few that matter waking it), and everything else on demand through `inspect`, each answer
labelled seen now, remembered (with its age) or inferred (heard). Mostly data mineflayer already
parses; the exceptions were sound names (an off-by-one in mineflayer's lookup) and biome and
enchantment names (the server's synced registries).
