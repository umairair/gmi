# Founder playtest scripts

The scripts the STATUS "Founder input wanted" `[playtest]` lines refer to (moved out of STATUS to keep the handoff small). Agents: update a script when the behaviour it tests changes; remove it once its criterion is ticked or rejected (TASTE records the verdict).

**Open-world playtest in one click:** the dashboard's **Start playtest** (or `npm run playtest -- --player <name>`, default `umairforce`) restarts the test server, runs the bot on the latest pushed code, and once you join puts you both in survival at the same fresh spot 1500-4000 blocks out, with your spawn set there (`scripts/playtest.ts`). For the scripted playtests below:

Minecraft launcher: release 1.21.11 -> Multiplayer -> Direct Connect `localhost`. Start the server and the bot first (`npm run server:start`, then `npm run bot` in another tab). The bot now also acts on its own between requests; for A-D, `GMI_MIND=off npm run bot` if that gets in the way.

**E. Its own player (S4, about 10 minutes):** `npm run arena -- --player <YourName> --arena grove`, then stay out of sight for a minute and ask it nothing: it should pick its own work (wood, a table, tools). Walk up to it (one short greeting at most), ask it for something mid-task (yours goes first, then it goes back to its own work), stand around at dusk (with no bed or house it should wall itself in with blocks it carries, and dig out in the morning). Build something small in front of it (leave a block out, or spell a letter in wool) and ask "does that look right?": it should look (a rendered picture of what it sees) and answer about what is actually there. Questions: does it feel like it is doing what it wants, or like a script? Too chatty or too quiet? Any dumb choices?

**F. Mining together (A7, about 5 minutes):** `npm run arena -- --player <YourName> --arena quarry` (open ground, then a block of solid stone with some coal and iron in it). Bring a stone pickaxe (`/give <YourName> stone_pickaxe`; the bot gets nothing: it has to make its own, so first `/give GMI_Alpha oak_log 5`).
1. Stand at the stone face and say `let's mine` (or in your own words). It should say it will make a pickaxe, craft one, then start its own tunnel 3 blocks to one side of you.
2. Tunnel straight in at your own pace for 15-20 blocks, stopping now and then. It should keep roughly level with you in its own tunnel, take the coal its walls show, and never dig into your tunnel or stand in front of you.
3. Optional: `/summon zombie` behind it in its tunnel: it should fight, then go back to digging. Say `stop` to end it.
Questions: does it feel like mining with a friend, or like a machine next to you? Is 3 blocks the right spacing, and is its pace right (it ends a few blocks behind)? Would you want it to say something when it finds ore, or light its tunnel?

**A. Night survival (S1, about 10 minutes):** `npm run arena -- --player <YourName> --arena field --night` (dusk, mobs spawning, iron sword, armour and bread for you and the bot; real nights last ~7 minutes).
1. Say `follow me` and walk around the field as it gets dark. It should fight whatever comes for it, eat when hungry at a pause, and keep following you.
2. When a creeper comes, watch it hit and back off rather than stand next to a hissing creeper.
3. Fight alongside it: it should never hit you, sword sweeps included.
4. If it dies, it should respawn, say one short line in chat and come back to you (or ask for coords if it can't see you).
Questions: competent, or suicidal or cowardly? Any moment where it looked like it was fighting itself (stutter, turning back and forth)? Is the death line OK?

**B. Swimming (A1, about 10 minutes):** `npm run arena -- --player <YourName> --arena pool`. Then in the pool:
1. Say `follow me`, then dive (look down, sprint-swim) and swim around near the bottom and under the roofed strip for 20-30 s. Watch it dive after you, keep up, and leave to breathe when it needs to (and come back down).
2. Surface and climb out; it should follow you out without a detour.
3. Say `stop` while it is deep under the roof and wait: it should go up into the air pocket notched in the roof (not out to open water).
4. Watch its body while it sprint-swims: it should now lie horizontal like a swimming player (your previous playtest saw it "walking INSIDE the water").
5. Cliff: `npm run arena -- --player <YourName> --arena cliff`, stand on the cliff top with it, say `follow me` and dive into the deep pool: it should dive after you. Then walk to the shallow pool side and jump in: it should take the stairs, not jump.
Questions: does its swimming (and body pose) look like a player using the swim mechanic? Do its breath trips look sensible (timing, where it goes)? Does the dive look like what you'd do?

**D. Gathering (S3, about 5 minutes):** `npm run arena -- --player <YourName> --arena grove` (trees and a stone mound with some iron showing).
1. Say `get me 6 logs`, then `make a wooden pickaxe`, then `get a stone pickaxe`, standing near it. Watch it chop, put a table down, craft, and walk to the mound for stone.
2. Say `mine some iron`: it takes the ore it can see; ask for more (`get me 6 iron`) and it tunnels into the mound until it finds the buried vein.
3. Say `make an iron pickaxe`: furnace, smelting (it waits by the furnace about 30 s), then the pickaxe.
4. Say `give me 3 logs` (it walks over, throws them at your feet and steps back), then put a chest down near it and say `put the cobble in the chest`, then `take 2 cobble from the chest`.
Questions: does the work look purposeful (sensible tree, no dithering), and is the pace like a player's? Is chopping from the bottom up and leaving the top logs OK? Does the tunnelling look like how you'd look for iron? Does handing items over feel like a player doing it?

**C. Chat and bodyguard (S2, about 5 minutes; chat goes to Claude Haiku 5.5 with the key in `.env.local`):** `npm run arena -- --player <YourName> --arena field --night`.
1. Ask it "are you a bot?" while it faces away: it should turn to you quickly and say it is an AI.
2. Say `come here then go to <x> <z>` (two steps, in order), then `be my bodyguard` and walk off from it as mobs come: it should go for mobs heading at you, not only those near it.
3. Say `ok back to normal mode`, then `go all out` and fight beside it (instant camera, no reaction delay), then `play like a human again`. Questions: are its replies short and teammate-like? Does the bodyguard read as protective? Do Human and Unrestrained feel different in a fight, and is Human's slower reaction OK?
