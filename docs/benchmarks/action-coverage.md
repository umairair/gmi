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
Part 3 (2026-11-27, 1 rep each, judged from the server's view via RCON or the other player's view):
`bench/scenarios/2026-11-27T12-17-28-375Z.json` (27/27: the 22 new scenarios below plus the five
earlier program scenarios as regression) and `bench/scenarios/2026-11-27T12-24-17-209Z.json`
(write_book, elytra_glide, and program_basics, body_inputs, boat_steer again after a locomotion change; 5/5).

| Input / interaction | Primitive | Status | Where exercised / what is missing |
|---|---|---|---|
| Move forward/back/strafe | `keys` (held N ticks, fall guard on) | Exercised | program_basics (forward 15 ticks), give_items (back) |
| Jump | `keys jump` | Exercised | program_basics (3 jumps) |
| Sneak | `keys sneak`, `input` frames | Exercised | body_inputs (the other player sees the crouch flag); input_bridge (sneak holds us at an edge: prismarine stops 0.14 past it, vanilla 0.3) |
| Sprint | `keys sprint` | Exercised | body_inputs (the other player sees the sprint flag) |
| Look at point/entity/player | `look` | Exercised | give_items, every block primitive aims first |
| Look by angle | `turn` | Exercised | program_basics |
| Walk to / approach | `goto`, `approach` | Exercised | chest_store, give_items, sleep_bed |
| Attack (tap) / fight one entity | `attack` (one swing), `kill` (the combat skill until it is dead) | Exercised | tag_swing_get (one sword swing, the pig loses 4+ hp); noskill kill_spider_by_chest, kill_husk_shut_door; players refused |
| Attack (hold: mining) | `mine` | Exercised | program_basics |
| Use item (tap / hold) | `use` | Exercised | body_inputs (eat bread, food 17 -> 20), shield_bow (shield raised in the off-hand and a bow drawn and loosed, both seen by the other player; one arrow used) |
| Use on block | `use_on`; `interact`/`open`/`close{pos}` on a non-container block right-click it | Exercised | program_basics (door); noskill lever, trapdoor, button, campfire with flint and steel, note block x5, fence gate; holdout4: poppy into a flower pot, water bucket into a cauldron, bone meal on a sapling, door shut |
| Place block | `place` (steps off the cell first), `pillar` (jump-place under itself) | Exercised | program_basics; noskill pillar_on_red_wool (`pillar`, 701df51), swap_red_wool_for_blue, carpet_behind_me |
| Hotbar slot | `hotbar` | Exercised | program_basics |
| Equip (hand, off-hand, armour) | `equip` (armour and shield default to their slots) | Exercised | program_basics (hand); shield_bow (shield to the off-hand); noskill gear_up_armor_shield, pull_out_shovel |
| Swap hands (F) | `swap_hands` | Exercised | body_inputs (the sword in hand goes to the off-hand) |
| Drop (Q, stack) | `drop` (optionally aimed `to`); `click{button:drop}` from a slot | Exercised | give_items, chat_give; noskill drop_half_bread_here |
| Pick up dropped items | `collect{item?,within}`; `mine` picks up its own drops | Exercised | noskill shear_white_sheep (wool), mine_iron_next_to_coal (raw iron) |
| Inventory clicks (move, split, swap slots) | `click{slot,button:left\|right\|shift\|drop\|swap,hotbar}`, `put{item,slot,count}` (pick up, place one at a time, put the rest back) | Exercised | body_inputs (4 of 10 cobblestone split into slot 20, a number-key swap of hotbar slots; checked in the server's inventory NBT). The number key for the off-hand (40) is not modelled by prismarine-windows: `swap_hands` covers it |
| Chest / barrel / shulker box | `open`, `deposit`, `withdraw`, `close`; skills `store`/`take` with `at` | Exercised | chest_store, chest_take, chat_store; noskill left chest, barrel, chest by the table, shulkers by colour, barrel to chest |
| Crafting (2x2, table) | `craft` | Exercised | craft_prim (sticks and a table in the 2x2 grid, the table placed, a wooden pickaxe at it) |
| Furnace / smoker / blast furnace | `open` as a furnace; `deposit` puts fuel or input in its slot, `withdraw` takes the output; cond `contains` | Exercised | noskill smelt_raw_iron_with_coal (input, fuel); furnace_take (output) |
| Anvil | `open`, `put`, `rename{text}`, `click` the output | Exercised | anvil_rename (an iron sword named "Blade", 5 levels) |
| Enchanting table | `open`, `put` item and lapis, `button{id}` (offer 0-2), `click` | Exercised | enchant_pickaxe (offer 0: efficiency I) |
| Brewing stand | `open`, `put` bottles/ingredient/blaze powder, `wait_until` the ingredient is used, `click` | Exercised | brew_awkward (3 water bottles + nether wart -> 3 awkward potions, ~20 s) |
| Smithing table | `open`, `put` template/item/material, `click` | Exercised | smithing_netherite (diamond -> netherite sword) |
| Grindstone | `open`, `put`, `click` | Exercised | grindstone_clean (sharpness removed) |
| Stonecutter | `open`, `put`, `button{item}` (tries the options until the output is that item), `click` | Exercised | stonecutter_bricks (4 stone -> 4 stone bricks) |
| Loom | `open`, `put` banner and dye, `button{id}` (pattern), `click` | Exercised | loom_banner (a red pattern on a white banner) |
| Cartography table | `open`, `put`, `click` | Exercised | cartography_zoom (a map made with `use` on an empty map, zoomed out with paper) |
| Lectern | `use_on` with a book places it; `open`, `button{id}` (1 back, 2 next, 3 take) | Exercised | lectern_read (a written book placed, turned to page 2) |
| Crafter | `open`, `put` into its grid | Exercised | crafter_fill (planks into slots 0 and 4) |
| Beacon | `open`, `put` the payment, `beacon{primary,secondary}` (the Done button) | Exercised | beacon_power (haste on a 3x3 iron pyramid, one ingot paid) |
| Book and quill | `write_book{pages,title}` (sign with a title) | Exercised | write_book (two pages, signed "Log") |
| Elytra | `glide{ticks}` (steps off the edge ahead past the fall guard, opens the wings, feathers the pitch to sink under 0.5 a tick) | Exercised | elytra_glide (off a 16-block tower, 30 blocks out, no damage; the other player sees the flying flag); no rockets, no steering beyond where it faces |
| Trade (villager) | `trade{target,index,count}` (opens it, selects the offer, pays, takes the result) | Exercised | trade_villager (1 emerald -> 6 bread, twice); wandering traders not handled (mineflayer opens villagers only) |
| Ride (boat, minecart, horse) | `mount`, `dismount` (sneak), `keys` steer | Exercised | boat_steer (row 12.8 blocks down a channel), ride_horse (28.8 blocks across the field), minecart_ride (pushed 2.9 blocks along rails), each by the server's count and ending out of the vehicle; noskill board_boat, ride_pig_by_hay (mount). Boats and mounts are client-simulated, so we move them as the vanilla client does (boat: still water only, no beaching, currents or ice; mounts: walking physics at the mount's speed, 1-block step, no charged horse jump or camel dash). Pig (with a carrot on a stick), strider, camel, donkey, mule use the horse code, not run |
| Entities: breed, shear, leash, milk, armour stand, item frame, name tag | `interact{target,item}` (interact-at, then interact, as the vanilla client; a position holding an entity means that entity) | Exercised | tag_swing_get (a name tag on a cow); noskill breed_cows_in_pen, feed_sheep_if_wheat, shear_white_sheep, leash, milk_cow_into_hay_chest, helmet_on_right_armor_stand, clock_in_top_frame |
| Signs | `sign{pos,lines}` (right-click to edit, the side we face) | Exercised | sign_write (a placed sign's front, a standing sign's back) |
| Sleep / wake | `sleep`, `wake` | Exercised | sleep_bed |
| Fish | `fish{ticks}` (cast, reel in on the bite splash, the catch flies to us) | Exercised | fish_pool (a cod in ~25 s) |
| Chat | `say` (sanitized, rate-limited) | Exercised | program_basics |
| A skill as one step | `get` (gather/mine/craft) | Exercised | tag_swing_get (`get` 4 sticks crafts them from planks) |

Not covered (deliberately): creative-only inputs (pick block, creative inventory), spectator,
the recipe book and advancement screens (client-side views), horse inventory (saddle and armour
through the mount's screen), bundles' scroll selection. Revisit when a request needs one.

Fixed on the way (part 3): mineflayer's `elytraFly` names the action `start_elytra_flying`
(1.21.11: `start_fall_flying`) and its container opener refuses crafters; mineflayer stops its physics tick while riding, so every program wait
after a `mount` hung and the tick limit never ran out (programs now keep a 20 Hz clock while
riding); mineflayer's `dismount` sends jump (1.21.2+ gets out on sneak) and never noticed getting
out of a boat (`fixDismount`); `stone` in a program meant cobblestone (exact item ids are kept now,
except in `get`).

## Universal-control audit (2026-11-27, founder direction; ROADMAP A11 "Input combinations", "Uncommon mechanics")
Every vanilla input has a primitive (above), but two things still bound what the model can do:
- **Inputs combine on one tick (done 2026-11-27, 2bdc089-bd9aa36).** The `input` step is a list of tick
  frames (movement keys, `look` a target or `turn` angles, `attack` clicked on the frame's first tick,
  `use` held: a block in hand goes on the face under the crosshair every 4 ticks, any other item is
  drawn/raised/eaten until a frame without use; `until` a condition), run by the interpreter with the
  fall guard on; `falling` is a condition (the last move went down: what makes a hit critical).
  In-world, judged from the server: `input_crit` (cow 10 -> 4 with a wooden sword: a critical),
  `input_bow_strafe` (2.75 blocks sideways with the bow drawn, cow hit), `input_bridge` (5 blocks
  backwards over a pit, never fell), 9/9 at bd9aa36 (`bench/scenarios/2026-11-27T20-28-25-938Z.json`).
  Composed by the live model from the tool description (`npm run noskill -- --set inputs`, lines
  written with their scenes, not blind): Opus 5.5 3/3, Haiku 5.5 1/3 at bd9aa36
  (`bench/noskill/2026-11-27T20-29-38-191Z-inputs.json`, `...20-30-18-331Z-inputs.json`); Haiku hits
  the critical but looses arrows mid-strafe and bridges too briefly. Limits: no lead for our own motion
  on arrows (a shot on the move at 10 blocks misses; stand a few ticks first); the pitch spring takes
  ~25 ticks for an 85-degree look down; our sneak stops 0.14 past an edge (prismarine physics; vanilla
  0.3), enough for a bridge at 84-86 degrees; rockets while gliding and mining while walking not run.
- **Uncommon mechanics are covered by shared primitives but never run:** throwables (snowball, egg,
  ender pearl, splash potion: `look` + `use`), crossbow (load by holding `use`, then fire), trident
  (throw, riptide), buckets (water, lava, powder snow, fish: `use_on`), redstone (dust, repeater delay,
  comparator mode, observer, piston: `place`, `use_on`), a nether portal (build, light, enter; the
  dimension change is not observed), totem in the off-hand, brush, spyglass, goat horn, horse
  inventory (saddle and armour through the mount's screen: Missing), charged horse jump and camel
  dash (Missing). Run by the blind `uncommon` set (2026-11-27, `docs/benchmarks/noskill.md`): first run 5/12,
  tuned 8/12; in-world now: repeater, dust and lever, a nether portal, crossbow loading, a trident, a lava
  cauldron, a totem, horse saddle and armour; open: pearl, splash potion, axolotl bucket, elytra rockets.
