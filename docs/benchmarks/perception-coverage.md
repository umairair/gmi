# Perception coverage (ROADMAP A11 "Perception parity")

Every source of information a vanilla Java 1.21.11 player has, and how the model gets it. The
action side is `action-coverage.md`. Audit 2026-11-27 against the code at `d442324`: what the mind
sees is the `observation` in `adapter/src/mind/wire.ts`, what chat sees is the `state` in
`chat/gateway.ts` `buildRequest`, and both use `act/perceive.ts`.

**How:** Always = in every observation; Wake = an event wakes the mind and names it; Demand = the
model asks for it (a tool); Program = only a program predicate can test it; Reflex = deterministic
code uses it, the model never sees it; Missing = nobody gets it. **Source** is where a legitimate
client gets it (mineflayer field or event). Rows marked Excluded are deliberately left out.

| Information | How (now) | Source | Gap |
|---|---|---|---|
| **Sight** | | | |
| Entities in line of sight (type, id, position, name, facing, baby, colour, profession, variant) | Always (24 blocks, 10 nearest) | `bot.entities` + ray | none for what is listed; more than 10 are dropped silently |
| Notable and stand-out blocks in sight, structures' extent and gaps, what is next to what | Always (16 blocks) | world + ray | — |
| Ground near it (water, holes and depth, crops ripe, islands) | Always (10 blocks) | world + ray | — |
| Rendered first-person view | Demand (`look`) | `act/sight.ts` | flat colours, no textures or light |
| Terrain beyond 10 blocks (hills, cliffs, cave mouths, exposed ore faces, a village roofline) | Missing (only in a `look` picture) | world + ray | no structured far view |
| Light level, dark spots where mobs spawn | Missing | block light / sky light | |
| Others' held item and armour | Missing | `entity.equipment`, `entityEquip` | can't tell an armed player or a skeleton from an unarmed one |
| Others' actions: swinging, eating, crouching, breaking a block (progress) | Missing | `entitySwingArm`, `entityEat`, `entityCrouch`, `blockBreakProgressObserved` | |
| Blocks changing in sight (placed, broken, a door opened, a crop grown) | Missing as events | `blockUpdate` filtered by sight | it notices only by comparing observations |
| Mob hurt or killed, item picked up by someone | Missing (only its own hurt wakes it) | `entityHurt`, `entityDead`, `playerCollect` | |
| Projectiles in flight | Always as entities (no velocity) | `bot.entities` | no direction or landing point |
| Particles (smoke, potion swirls, portal, crit, explosion) | Missing | `particle` | low value except a few (a potion's effect, a lit furnace) |
| **Sound** (vanilla subtitles: a name and a direction, heard through walls) | | | |
| Footsteps, mob sounds, explosions, mining, doors, chests, pistons, a player hit | Missing | `soundEffectHeard`, `hardcodedSoundEffectHeard` (name, position, volume) | it can't hear a creeper hiss, a zombie behind a wall or someone mining nearby |
| **Its body** | | | |
| Position, facing | Always | `bot.entity` | — |
| Velocity, on ground, in water or lava, on fire, falling | Program (`in_water`, `on_ground`) and Reflex | `bot.entity` | the model doesn't see them |
| Hazards beside it (lava, a drop, cactus, powder snow) | Reflex | world | the model doesn't see them |
| **Its state** | | | |
| Health, food | Always | `bot.health`, `bot.food` | — |
| Saturation, air | Missing | `bot.foodSaturation`, `bot.oxygenLevel` | |
| Inventory (item counts) | Always | `bot.inventory` | no slots, so not what is held or worn |
| Held item, off-hand, armour worn | Program (`holding`) | `bot.heldItem`, `bot.inventory.slots[5..8,45]` | |
| Durability of tools and armour, enchantments | Missing | item NBT components | it can't know its pickaxe is about to break |
| Experience level | Missing | `bot.experience` | matters for enchanting and anvils |
| Status effects (poison, regeneration, fire resistance...) | Missing | `bot.entity.effects`, `entityEffect` | |
| Cooldowns (attack charge, ender pearl, shield after an axe) | Missing | attack timer is client-side; `set_cooldown` packet | |
| **Environment** | | | |
| Day or night | Always (two values) | `bot.time.timeOfDay` | no dusk or dawn warning, no moon phase |
| Weather (rain, thunder) | Missing | `bot.isRaining`, `bot.thunderState` | thunder means mobs by day; rain stops fire |
| Biome, dimension | Missing | `bot.blockAt(..).biome`, `bot.game.dimension` | |
| **Social** | | | |
| Chat lines | Wake, with the last 12 messages | `chat` | — |
| Players online, a player coming into view | Always / Wake | `bot.players` | — |
| What each player did with it before (gave, asked, hit, helped) | Missing | its own log | A9 |
| **History** | | | |
| Recent events (12), its own goal and its last ended goals, what it just did | Always | `mind/loop.ts`, `mind/goals.ts` | — |
| Skills and lessons that share words with now | Always (retrieved) | `learn/` | word overlap only |
| What a container held when it last closed it | Always (while the block stands) | its own window | — |
| Places, resources, structures and threats it saw (where the iron was, its base, a ravine) | Missing | its own perception over time | A9; today it forgets a block once it walks away |
| Where it died and why | Missing | `death`, its own log | |
| **Prediction** | | | |
| Where a mob or player is going, where a projectile lands, a creeper's fuse, a fall's damage | Reflex (some) | velocities over ticks | the model gets none of it |
| **Excluded (no legitimate player has it)** | | | |
| Blocks or entities behind walls, unloaded or unexplored chunks, other players' inventories or health, the seed, server-side state | Excluded | — | the no-x-ray rule (`act/sight.ts`, `perceive.ts` ray tests) |

## Shape of the fix (ARCHITECTURE "Full control", Perception)
Most Missing rows are fields and events mineflayer already parses; no protocol work is needed.
Three tiers keep calls small: a few compact fields in every observation (held, armour, durability
under 10%, air, effects, XP level, weather, biome, dimension, time to dusk); events that wake the
mind or join `earlier` (sounds with a direction, blocks changing in sight, others' hits and equipment,
a mob dying); everything else on demand through one `inspect` tool (a block's states, an entity's
details and equipment, everything of a kind in sight, a remembered place or resource), each answer
labelled seen now, remembered (with its age) or inferred.
