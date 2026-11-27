# Action coverage (ROADMAP A11 "Complete action set")

Every vanilla Java 1.21.11 player input and interaction, and how a program can do it
(`adapter/src/act/program.ts` primitives, run by `act/interpreter.ts` through `act/hands.ts`).
**Status:** Exercised = run in-world by a saved scenario or smoke check (named); Implemented = a
validated primitive exists, not yet run in-world; Partial = only part of the input is covered;
Missing = nothing yet. The criterion is met when every row is Exercised.

Evidence at 980e018: `bench/scenarios/2026-11-27T09-13-52-826Z.json` (give_items, chest_store,
chest_take, program_basics, sleep_bed, 3/3 each), `bench/smoke/smoke-2026-11-27T09-16-53-538Z.json`
(chat_give, chat_store). "noskill" rows: a live model (Haiku 5.5) wrote the program and it passed its
world-state check, `bench/noskill/` (table `docs/benchmarks/noskill.md`), 625cb5d-d38e392, and 701df51-8ce4171 (kill, pillar, set 4).

| Input / interaction | Primitive | Status | Where exercised / what is missing |
|---|---|---|---|
| Move forward/back/strafe | `keys` (held N ticks, fall guard on) | Exercised | program_basics (forward 15 ticks), give_items (back) |
| Jump | `keys jump` | Exercised | program_basics (3 jumps) |
| Sneak | `keys sneak` | Implemented | not run; no edge-sneak in our physics model |
| Sprint | `keys sprint` | Implemented | not run |
| Look at point/entity/player | `look` | Exercised | give_items, every block primitive aims first |
| Look by angle | `turn` | Exercised | program_basics |
| Walk to / approach | `goto`, `approach` | Exercised | chest_store, give_items, sleep_bed |
| Attack (tap) / fight one entity | `attack` (one swing), `kill` (the combat skill until it is dead) | Exercised (kill) | noskill kill_spider_by_chest (holdout2 rerun, 701df51), kill_husk_shut_door (holdout4); a single `attack` swing not passed alone; players refused |
| Attack (hold: mining) | `mine` | Exercised | program_basics |
| Use item (tap / hold) | `use` | Implemented | eat, bow, shield, fishing rod cast: not run in a program |
| Use on block | `use_on`; `interact`/`open`/`close{pos}` on a non-container block right-click it | Exercised | program_basics (door); noskill lever, trapdoor, button, campfire with flint and steel, note block x5, fence gate; holdout4: poppy into a flower pot, water bucket into a cauldron, bone meal on a sapling, door shut |
| Place block | `place` (steps off the cell first), `pillar` (jump-place under itself) | Exercised | program_basics; noskill pillar_on_red_wool (`pillar`, 701df51), swap_red_wool_for_blue, carpet_behind_me |
| Hotbar slot | `hotbar` | Exercised | program_basics |
| Equip (hand, off-hand, armour) | `equip` (armour and shield default to their slots) | Exercised | program_basics (hand); noskill gear_up_armor_shield (4 armour slots, shield off-hand), pull_out_shovel (hotbar item) |
| Swap hands (F) | — | Missing | `equip ... off-hand` covers the effect, not the key |
| Drop (Q, stack) | `drop` (optionally aimed `to`) | Exercised | give_items, chat_give; noskill drop_half_bread_here |
| Pick up dropped items | `collect{item?,within}`; `mine` picks up its own drops | Exercised | noskill shear_white_sheep (wool), mine_iron_next_to_coal (raw iron) |
| Inventory clicks (move, split, swap slots) | — | Missing | only container transfers and crafting below |
| Chest / barrel / shulker box | `open`, `deposit`, `withdraw`, `close`; skills `store`/`take` with `at` | Exercised | chest_store, chest_take, chat_store; noskill left chest, barrel, chest by the table, shulkers by colour, barrel to chest |
| Crafting (2x2, table) | `craft` | Implemented | the gather skill crafts (iron_pickaxe scenario), the primitive itself not run |
| Furnace / smoker / blast furnace | `open` as a furnace; `deposit` puts fuel or input in its slot, `withdraw` takes the output; cond `contains` | Exercised (input, fuel) | noskill smelt_raw_iron_with_coal (holdout2, 57e3115); taking the output in a program not passed yet (smoker case) |
| Anvil, enchanting, brewing, smithing, grindstone, stonecutter, loom | — | Missing | |
| Trade (villager) | `interact` opens it | Partial | no trade-selection primitive |
| Ride (boat, minecart, horse) | `mount`, `dismount`, `keys` steer | Exercised (mount) | noskill board_boat, ride_pig_by_hay; steering not run |
| Entities: breed, shear, leash, milk, armour stand, item frame, name tag | `interact{target,item}` (interact-at, then interact, as the vanilla client; a position holding an entity means that entity) | Exercised (breed, feed, shear, leash, milk, armour stand, item frame) | noskill breed_cows_in_pen, feed_sheep_if_wheat, shear_white_sheep, leash (holdout3 rerun); holdout4 milk_cow_into_hay_chest, helmet_on_right_armor_stand, clock_in_top_frame; name tag not run |
| Sleep / wake | `sleep`, `wake` | Exercised | sleep_bed |
| Fish | `use` with a rod | Implemented | no reel-in-on-bite (needs a `wait_for` bobber event) |
| Chat | `say` (sanitized, rate-limited) | Exercised | program_basics |
| A skill as one step | `get` (gather/mine/craft) | Implemented | not run inside a program |
