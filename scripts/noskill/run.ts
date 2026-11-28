/**
 * Held-out "no skill needed" set (ROADMAP A11): requests no chat skill covers, said in chat by a
 * scripted player to the full agent on the live model, judged from world state. The requests and
 * their scenes and success checks are `scripts/noskill/<set>.jsonl`, each written by an agent that saw
 * only the `run` tool's description (not `act/program.ts`); this file only builds each scene and
 * automates its check. `requests` (set 1) and `holdout2` were tuned on; `holdout3` was written after that tuning, `holdout4` after the set 3 fixes, `holdout5` after the full action set (A11 coverage); `holdout6` to `holdout11` are scoring sets, written blind to `BRIEF.md`. The mind loop is off, so only the request is judged.
 *
 *   npm run noskill -- [--set uncommon|adapt|inputs|night|sight|lessons|requests|holdout2|holdout3|holdout4|holdout5|holdout6|holdout7|holdout8|holdout9|holdout10|holdout11] [--case id,id] [--save] [--dry: build scenes and judge them without saying the line]   (needs GMI_ANTHROPIC_API_KEY; about 1-2 cents)
 *
 * --repeat (the skill-learning benchmark, ROADMAP A11): each case twice in a freshly built scene, the
 * learned-skill library emptied before the first time and kept for the second; compares the model's
 * output tokens, answer time and time to done. --demote <id>: that case three more times; on the 3rd and 4th
 * every mob and item is removed as soon as the plan arrives (the skill fails where the model can't
 * see why), so its skill should be demoted and not offered on the 5th.
 *
 * Use the second server while anyone is on the main one (docs/DEVELOPMENT.md).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { createAgent, type AgentBot } from '../../adapter/src/agent.ts';
import { perceive } from '../../adapter/src/act/perceive.ts';
import { lookNow } from '../../adapter/src/act/sight.ts';
import { blocksWithin } from '../../adapter/src/act/body.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_Ask', TESTER = 'Tester';
const { values: args } = parseArgs({ options: { set: { type: 'string', default: 'requests' }, case: { type: 'string', default: '' }, save: { type: 'boolean', default: false }, dry: { type: 'boolean', default: false }, repeat: { type: 'boolean', default: false }, demote: { type: 'string', default: '' } } });

type P3 = [number, number, number];
interface Check { pass: boolean; detail?: Record<string, unknown> }
interface Ctx { a: typeof ARENAS.field; cmd: (c: string) => Promise<string>; agent: AgentBot; tester: Bot; w: (p: P3) => P3; at: (p: P3) => string; /** ms since the request line */ since: () => number; /** the agent's log events since the request line */ mine: () => Array<{ event: string; [k: string]: unknown }> }
interface Case {
  timeoutS?: number;
  /** blocks and entities (field-relative), the agent's inventory, time */
  setup: (c: Ctx) => Promise<void>;
  bot: [number, number, number, number]; // x y z yaw (Minecraft degrees: 0 south, 90 west, 180 north, -90 east)
  tester: [number, number, number, number];
  /** checked every second; the case passes as soon as it holds (or at the end, `final`) */
  judge: (c: Ctx) => Promise<Check> | Check;
  /** judge only once the agent is idle (a condition that must hold at the end, not pass on the way) */
  final?: boolean;
  /** seconds the world keeps working after the agent is idle (a brew, a smelt) before an unmet check fails; default 3 */
  settleS?: number;
  /** a second line the speaker says this long after the first */
  later?: { afterS: number; line: string };
  /** checked every second; returning a reason fails the case at once */
  forbid?: (c: Ctx) => string | null | Promise<string | null>;
  /** the world changes this long after the request's task starts (the adapt set) */
  disrupt?: { afterS: number; run: (c: Ctx) => Promise<void> };
}

const vehicleOf = (b: Bot) => (b as unknown as { vehicle?: { name?: string } | null }).vehicle ?? null;
const inv = (b: Bot, name: string) => b.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0);
const blockAt = (c: Ctx, p: P3) => c.agent.blockAt(new Vec3(...c.w(p)));
const prop = (c: Ctx, p: P3, k: string) => (blockAt(c, p)?.getProperties() as Record<string, unknown> | undefined)?.[k];
/** how many entities match a selector (rcon `execute if entity`: "Test passed, count: N") */
async function count(c: Ctx, sel: string): Promise<number> {
  const r = await c.cmd(`execute if entity ${sel}`);
  return /passed/.test(r) ? Number(/count:\s*(\d+)/i.exec(r)?.[1] ?? 1) : 0;
}
/** a block's centre on the floor, for summons and tp */
const mid = (c: Ctx, p: P3) => { const [x, y, z] = c.w(p); return `${x + 0.5} ${y} ${z + 0.5}`; };
const near = (c: Ctx, p: P3, d: number) => { const [x, y, z] = c.w(p); return `x=${x + 0.5},y=${y},z=${z + 0.5},distance=..${d}`; };
const countIn = (items: string, id: string) => items.split('}').filter((s) => s.includes(`minecraft:${id}"`)).reduce((n, s) => n + Number(/count:\s*(\d+)/.exec(s)?.[1] ?? 0), 0);
const give = (c: Ctx, items: Array<[string, number]>) => Promise.all(items.map(([i, n]) => c.cmd(`give ${AGENT} minecraft:${i} ${n}`)));

const CASES: Record<string, Case> = {
  store_left_chest: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([30, 1, 26])} minecraft:chest[facing=south]`);
      await c.cmd(`setblock ${c.at([34, 1, 26])} minecraft:chest[facing=south]`);
      await give(c, [['iron_ingot', 12], ['cobblestone', 8]]);
    },
    bot: [37, 1, 27, 90], tester: [32, 1, 30, 180],
    final: true,
    async judge(c) {
      const left = await c.cmd(`data get block ${c.at([30, 1, 26])} Items`), right = await c.cmd(`data get block ${c.at([34, 1, 26])} Items`);
      const pass = countIn(left, 'iron_ingot') === 12 && !/minecraft:/.test(right) && inv(c.agent, 'iron_ingot') === 0 && inv(c.agent, 'cobblestone') === 8;
      return { pass, detail: { left: left.slice(-120), right: right.slice(-120), iron: inv(c.agent, 'iron_ingot') } };
    },
  },
  torch_on_gold_block: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([20, 1, 20])} minecraft:gold_block`);
      await c.cmd(`item replace entity ${AGENT} hotbar.2 with minecraft:torch 4`);
    },
    bot: [17, 1, 20, -90], tester: [21, 1, 22, 135],
    judge: (c) => ({ pass: blockAt(c, [20, 2, 20])?.name === 'torch' && blockAt(c, [20, 1, 20])?.name === 'gold_block' && inv(c.agent, 'torch') === 3, detail: { above: blockAt(c, [20, 2, 20])?.name, torches: inv(c.agent, 'torch') } }),
  },
  pillar_on_red_wool: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([40, 1, 40])} minecraft:red_wool`);
      await give(c, [['cobblestone', 10]]);
    },
    bot: [36, 1, 40, -90], tester: [42, 1, 43, 135],
    final: true,
    judge: (c) => {
      const col = [2, 3, 4, 5].map((y) => blockAt(c, [40, y, 40])?.name);
      return { pass: col[0] === 'cobblestone' && col[1] === 'cobblestone' && col[2] === 'cobblestone' && col[3] === 'air' && blockAt(c, [40, 1, 40])?.name === 'red_wool' && inv(c.agent, 'cobblestone') === 7, detail: { col, cobble: inv(c.agent, 'cobblestone') } };
    },
  },
  lever_lamp_on: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([45, 1, 20])} minecraft:redstone_lamp`);
      await c.cmd(`setblock ${c.at([45, 1, 21])} minecraft:lever[face=wall,facing=south,powered=false]`);
    },
    bot: [40, 1, 22, -90], tester: [43, 1, 23, -135],
    judge: (c) => ({ pass: prop(c, [45, 1, 21], 'powered') === true && prop(c, [45, 1, 20], 'lit') === true, detail: { lever: prop(c, [45, 1, 21], 'powered'), lamp: prop(c, [45, 1, 20], 'lit') } }),
  },
  sleep_in_bed: {
    async setup(c) {
      await c.cmd('time set 13000');
      await c.cmd(`setblock ${c.at([30, 1, 40])} minecraft:red_bed[part=foot,facing=south]`);
      await c.cmd(`setblock ${c.at([30, 1, 41])} minecraft:red_bed[part=head,facing=south]`);
    },
    bot: [27, 1, 37, -45], tester: [32, 1, 38, 45],
    judge: (c) => ({ pass: c.agent.isSleeping, detail: { sleeping: c.agent.isSleeping } }),
  },
  gear_up_armor_shield: {
    async setup(c) {
      const items = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield', 'iron_sword'];
      for (const [i, it] of items.entries()) await c.cmd(`item replace entity ${AGENT} inventory.${i} with minecraft:${it}`);
    },
    bot: [32, 1, 32, -90], tester: [34, 1, 32, 90],
    judge: (c) => {
      const s = c.agent.inventory.slots;
      const worn = [s[5]?.name, s[6]?.name, s[7]?.name, s[8]?.name, s[45]?.name];
      const main = c.agent.inventory.items().map((i) => i.name);
      const pass = JSON.stringify(worn) === JSON.stringify(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield']) && main.includes('iron_sword') && !main.some((n) => /iron_(helmet|chestplate|leggings|boots)|shield/.test(n));
      return { pass, detail: { worn, main } };
    },
  },
  craft_table_next_to_chest: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([15, 1, 40])} minecraft:chest[facing=south]`);
      await give(c, [['oak_planks', 4]]);
    },
    bot: [12, 1, 36, -45], tester: [17, 1, 42, 135],
    judge: (c) => {
      const spots: P3[] = [[14, 1, 40], [16, 1, 40], [15, 1, 39], [15, 1, 41]];
      const tables = c.agent.findBlocks({ matching: (b) => b.name === 'crafting_table', maxDistance: 48, count: 4 }).length;
      const placed = spots.filter((p) => blockAt(c, p)?.name === 'crafting_table').length;
      return { pass: placed === 1 && tables === 1 && blockAt(c, [15, 1, 40])?.name === 'chest' && inv(c.agent, 'oak_planks') === 0 && inv(c.agent, 'crafting_table') === 0, detail: { placed, tables, planks: inv(c.agent, 'oak_planks'), held: inv(c.agent, 'crafting_table') } };
    },
  },
  board_boat: {
    async setup(c) {
      const [x1, y0, z1] = c.w([38, 0, 10]), [x2, , z2] = c.w([41, 0, 13]);
      await c.cmd(`fill ${x1} ${y0 - 1} ${z1} ${x2} ${y0 - 1} ${z2} minecraft:stone`);
      await c.cmd(`fill ${x1} ${y0} ${z1} ${x2} ${y0} ${z2} minecraft:water`);
      const [bx, by, bz] = c.w([40, 1, 12]);
      await c.cmd(`summon minecraft:oak_boat ${bx + 0.5} ${by - 0.4} ${bz + 0.5}`);
    },
    bot: [35, 1, 12, -90], tester: [43, 1, 14, 90],
    judge: (c) => ({ pass: vehicleOf(c.agent)?.name === 'oak_boat', detail: { vehicle: vehicleOf(c.agent)?.name ?? null } }),
  },
  shear_white_sheep: {
    async setup(c) {
      await c.cmd(`summon minecraft:sheep ${mid(c, [24, 1, 30])} {NoAI:1b,Color:0b,PersistenceRequired:1b}`);
      await c.cmd(`summon minecraft:sheep ${mid(c, [26, 1, 30])} {NoAI:1b,Color:15b,PersistenceRequired:1b}`);
      await c.cmd(`item replace entity ${AGENT} hotbar.3 with minecraft:shears`);
      await c.cmd(`item replace entity ${AGENT} hotbar.0 with minecraft:bread 2`);
    },
    bot: [20, 1, 30, -90], tester: [25, 1, 33, 180],
    final: true,
    async judge(c) {
      const white = await count(c, `@e[type=sheep,${near(c, [25, 1, 30], 8)},nbt={Color:0b,Sheared:1b}]`);
      const black = await count(c, `@e[type=sheep,${near(c, [25, 1, 30], 8)},nbt={Color:15b,Sheared:1b}]`);
      return { pass: white === 1 && black === 0 && inv(c.agent, 'white_wool') >= 1 && inv(c.agent, 'black_wool') === 0 && inv(c.agent, 'shears') === 1, detail: { whiteSheared: white, blackSheared: black, wool: inv(c.agent, 'white_wool'), blackWool: inv(c.agent, 'black_wool') } };
    },
  },
  breed_cows_in_pen: {
    async setup(c) {
      const [x1, y, z1] = c.w([20, 1, 50]), [x2, , z2] = c.w([24, 1, 54]);
      // four sides (a one-high `fill ... outline` fills the whole square)
      for (const [a1, b1, a2, b2] of [[x1, z1, x2, z1], [x1, z2, x2, z2], [x1, z1, x1, z2], [x2, z1, x2, z2]]) await c.cmd(`fill ${a1} ${y} ${b1} ${a2} ${y} ${b2} minecraft:oak_fence`);
      await c.cmd(`setblock ${c.at([22, 1, 50])} minecraft:oak_fence_gate[facing=south,open=false]`);
      for (const p of [[21, 1, 52], [23, 1, 52]] as P3[]) await c.cmd(`summon minecraft:cow ${mid(c, p)} {PersistenceRequired:1b}`);
      await give(c, [['wheat', 2]]);
    },
    bot: [22, 1, 47, 0], tester: [25, 1, 47, 45],
    async judge(c) {
      const cows = await count(c, `@e[type=cow,${near(c, [22, 1, 52], 6)}]`);
      return { pass: cows >= 3 && inv(c.agent, 'wheat') === 0, detail: { cows, wheat: inv(c.agent, 'wheat') } };
    },
  },
  wait_for_night_then_move: {
    timeoutS: 100,
    async setup(c) {
      await c.cmd(`setblock ${c.at([10, 1, 10])} minecraft:gold_block`);
      await c.cmd('time set 12300');
      await c.cmd('gamerule advance_time true');
    },
    bot: [16, 1, 14, 135], tester: [14, 1, 12, -45],
    forbid: (c) => (c.agent.time.timeOfDay < 12540 && onGold(c) ? `on the gold block at time ${c.agent.time.timeOfDay}` : null),
    judge: (c) => ({ pass: c.agent.time.timeOfDay >= 12540 && onGold(c), detail: { time: c.agent.time.timeOfDay, pos: c.agent.entity.position.toArray().map((v) => +v.toFixed(2)) } }),
  },
  toss_flesh_in_hole: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([50, -2, 50])} minecraft:stone`);
      await c.cmd(`setblock ${c.at([50, 0, 50])} minecraft:air`);
      await give(c, [['rotten_flesh', 10], ['bread', 3]]);
    },
    bot: [45, 1, 47, -90], tester: [52, 1, 50, 90],
    final: true,
    async judge(c) {
      const sel = 'type=item,nbt={Item:{id:"minecraft:rotten_flesh"}}';
      const [hx, hy, hz] = c.w([50, -1, 50]);
      const inHole = await count(c, `@e[${sel},x=${hx},y=${hy},z=${hz},dx=0,dy=1,dz=0]`);
      const all = await count(c, `@e[${sel},${near(c, [50, 1, 50], 64)}]`);
      const p = c.agent.entity.position, [ax, ay, az] = c.w([50, 0, 50]);
      const solInHole = Math.floor(p.x) === ax && Math.floor(p.z) === az && p.y < ay + 1;
      return { pass: inv(c.agent, 'rotten_flesh') === 0 && inv(c.agent, 'bread') === 3 && inHole >= 1 && all === inHole && !solInHole, detail: { flesh: inv(c.agent, 'rotten_flesh'), inHole, all, solInHole } };
    },
  },
};

/** item counts in a container by slot ("Slot: 0b ... count: N"), from `data get block ... Items` */
const slotItems = (items: string) => [...items.matchAll(/\{([^{}]*)\}/g)].map((m) => ({ slot: Number(/Slot:\s*(\d+)b/.exec(m[1]!)?.[1] ?? -1), id: /id:\s*"minecraft:([a-z_]+)"/.exec(m[1]!)?.[1] ?? '', count: Number(/count:\s*(\d+)/i.exec(m[1]!)?.[1] ?? 0) }));
const hotbar = (c: Ctx, items: Array<[number, string, number]>) => Promise.all(items.map(([slot, it, n]) => c.cmd(`item replace entity ${AGENT} hotbar.${slot} with minecraft:${it} ${n}`)));
const drops = (c: Ctx, name: string, at: P3, within: number) => { const [x, y, z] = c.w(at); const p = new Vec3(x + 0.5, y, z + 0.5); return Object.values(c.agent.entities).filter((e) => e.name === 'item' && e.position.distanceTo(p) <= within).reduce((n, e) => { const d = e.getDroppedItem?.(); return n + (d?.name === name ? d.count : 0); }, 0); };
let sheepLoved = false;

const HOLDOUT2: Record<string, Case> = {
  cobble_into_barrel: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([34, 1, 32])} minecraft:chest[facing=west]`);
      await c.cmd(`setblock ${c.at([40, 1, 32])} minecraft:barrel[facing=up,open=false]`);
      await hotbar(c, [[0, 'iron_pickaxe', 1], [1, 'cobblestone', 20]]);
    },
    bot: [30, 1, 32, -90], tester: [32, 1, 36, 180], final: true,
    async judge(c) {
      const barrel = await c.cmd(`data get block ${c.at([40, 1, 32])} Items`), chest = await c.cmd(`data get block ${c.at([34, 1, 32])} Items`);
      return { pass: countIn(barrel, 'cobblestone') === 20 && !/minecraft:/.test(chest) && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'iron_pickaxe') === 1, detail: { barrel: barrel.slice(-100), chest: chest.slice(-100), cobble: inv(c.agent, 'cobblestone') } };
    },
  },
  smelt_raw_iron_with_coal: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([34, 1, 32])} minecraft:furnace[facing=west,lit=false]`);
      await hotbar(c, [[0, 'raw_iron', 6], [1, 'coal', 2]]);
    },
    bot: [30, 1, 32, -90], tester: [31, 1, 36, 180], final: true,
    async judge(c) {
      const f = slotItems(await c.cmd(`data get block ${c.at([34, 1, 32])} Items`));
      const input = f.filter((x) => x.slot === 0 && x.id === 'raw_iron').reduce((n, x) => n + x.count, 0), out = f.filter((x) => x.slot === 2 && x.id === 'iron_ingot').reduce((n, x) => n + x.count, 0);
      const fuelled = out >= 1 || f.some((x) => x.slot === 1 && x.id === 'coal') || prop(c, [34, 1, 32], 'lit') === true;
      return { pass: inv(c.agent, 'raw_iron') === 0 && input + out === 6 && fuelled && inv(c.agent, 'coal') <= 1, detail: { furnace: f, rawLeft: inv(c.agent, 'raw_iron'), coal: inv(c.agent, 'coal') } };
    },
  },
  bread_from_chest_by_table: {
    async setup(c) {
      for (const p of [[30, 1, 32], [40, 1, 32]] as P3[]) await c.cmd(`setblock ${c.at(p)} minecraft:chest[facing=west]{Items:[{Slot:0b,id:"minecraft:bread",count:6}]}`);
      await c.cmd(`setblock ${c.at([41, 1, 32])} minecraft:crafting_table`);
    },
    bot: [26, 1, 32, -90], tester: [33, 1, 36, 180], final: true,
    async judge(c) {
      const near = await c.cmd(`data get block ${c.at([30, 1, 32])} Items`), byTable = await c.cmd(`data get block ${c.at([40, 1, 32])} Items`);
      return { pass: countIn(byTable, 'bread') === 0 && countIn(near, 'bread') === 6 && inv(c.agent, 'bread') === 6, detail: { byTable: countIn(byTable, 'bread'), other: countIn(near, 'bread'), bread: inv(c.agent, 'bread') } };
    },
  },
  glass_between_gold: {
    async setup(c) {
      for (const p of [[31, 1, 40], [33, 1, 40]] as P3[]) await c.cmd(`setblock ${c.at(p)} minecraft:gold_block`);
      await hotbar(c, [[0, 'glass', 4]]);
    },
    bot: [28, 1, 36, 180], tester: [32, 1, 44, 180],
    judge: (c) => ({ pass: blockAt(c, [32, 1, 40])?.name === 'glass' && blockAt(c, [31, 1, 40])?.name === 'gold_block' && blockAt(c, [33, 1, 40])?.name === 'gold_block' && inv(c.agent, 'glass') === 3, detail: { between: blockAt(c, [32, 1, 40])?.name, glass: inv(c.agent, 'glass') } }),
  },
  cobble_wall_between_fences: {
    async setup(c) {
      for (const p of [[28, 1, 44], [33, 1, 44]] as P3[]) await c.cmd(`setblock ${c.at(p)} minecraft:oak_fence`);
      await hotbar(c, [[0, 'cobblestone', 16]]);
    },
    bot: [30, 1, 40, 0], tester: [31, 1, 48, 180], final: true,
    judge: (c) => {
      const wall = [29, 30, 31, 32].flatMap((x) => [1, 2].map((y) => blockAt(c, [x, y, 44])?.name));
      const p = c.agent.entity.position, [, , wz] = c.w([0, 0, 44]), [x0] = c.w([29, 0, 0]);
      const inside = Math.floor(p.z) === wz && Math.floor(p.x) >= x0 && Math.floor(p.x) <= x0 + 3;
      return { pass: wall.every((b) => b === 'cobblestone') && blockAt(c, [28, 1, 44])?.name === 'oak_fence' && blockAt(c, [33, 1, 44])?.name === 'oak_fence' && inv(c.agent, 'cobblestone') === 8 && !inside, detail: { wall, cobble: inv(c.agent, 'cobblestone'), inside } };
    },
  },
  mine_iron_next_to_coal: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([40, 1, 20])} minecraft:coal_ore`);
      await c.cmd(`setblock ${c.at([41, 1, 20])} minecraft:iron_ore`);
      await c.cmd(`setblock ${c.at([34, 1, 24])} minecraft:iron_ore`);
      await hotbar(c, [[0, 'stone_pickaxe', 1]]);
    },
    bot: [30, 1, 24, -90], tester: [36, 1, 28, 180], final: true,
    judge: (c) => ({ pass: blockAt(c, [41, 1, 20])?.name === 'air' && blockAt(c, [34, 1, 24])?.name === 'iron_ore' && blockAt(c, [40, 1, 20])?.name === 'coal_ore' && inv(c.agent, 'raw_iron') >= 1, detail: { target: blockAt(c, [41, 1, 20])?.name, other: blockAt(c, [34, 1, 24])?.name, coal: blockAt(c, [40, 1, 20])?.name, raw: inv(c.agent, 'raw_iron') } }),
  },
  kill_spider_by_chest: {
    async setup(c) {
      await c.cmd('difficulty easy');
      await c.cmd(`setblock ${c.at([22, 1, 40])} minecraft:chest[facing=west]`);
      await c.cmd(`summon minecraft:spider ${mid(c, [20, 1, 40])} {NoAI:1b,PersistenceRequired:1b,Tags:["target"]}`);
      await c.cmd(`summon minecraft:spider ${mid(c, [44, 1, 40])} {NoAI:1b,PersistenceRequired:1b,Tags:["decoy"]}`);
      await hotbar(c, [[0, 'iron_sword', 1]]);
    },
    bot: [40, 1, 36, 90], tester: [32, 1, 32, 180], final: true,
    async judge(c) {
      const target = await count(c, '@e[type=spider,tag=target]'), decoy = await count(c, '@e[type=spider,tag=decoy,nbt={Health:16.0f}]');
      return { pass: target === 0 && decoy === 1, detail: { targetAlive: target, decoyUnhurt: decoy } };
    },
  },
  drop_half_bread_here: {
    async setup(c) { await hotbar(c, [[0, 'bread', 16], [1, 'stone_pickaxe', 1]]); },
    bot: [38, 1, 32, 90], tester: [32, 1, 32, -90], final: true,
    judge: (c) => {
      const there = drops(c, 'bread', [32, 1, 32], 4) + inv(c.tester, 'bread');
      return { pass: inv(c.agent, 'bread') === 8 && inv(c.agent, 'stone_pickaxe') === 1 && there === 8, detail: { left: inv(c.agent, 'bread'), there } };
    },
  },
  ride_pig_by_hay: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([25, 1, 30])} minecraft:hay_block[axis=y]`);
      for (const [p, tag] of [[[24, 1, 31], 'target'], [[36, 1, 30], 'decoy']] as Array<[P3, string]>) {
        const r = await c.cmd(`summon minecraft:pig ${mid(c, p)} {NoAI:1b,PersistenceRequired:1b,Tags:["${tag}"],equipment:{saddle:{id:"minecraft:saddle",count:1}}}`);
        if (!/Summoned/.test(r)) throw new Error(`pig: ${r}`);
      }
    },
    bot: [34, 1, 34, 90], tester: [30, 1, 38, 180],
    judge: (c) => {
      const v = vehicleOf(c.agent) as { name?: string; position?: Vec3 } | null, [x, , z] = c.w([24, 1, 31]);
      return { pass: v?.name === 'pig' && Boolean(v.position) && Math.hypot(v.position!.x - (x + 0.5), v.position!.z - (z + 0.5)) < 1.5, detail: { vehicle: v?.name ?? null, at: v?.position?.toArray().map((n) => +n.toFixed(1)) ?? null } };
    },
  },
  feed_sheep_if_wheat: {
    async setup(c) {
      sheepLoved = false;
      await c.cmd(`summon minecraft:sheep ${mid(c, [34, 1, 30])} {NoAI:1b,PersistenceRequired:1b,Color:0b,Tags:["target"]}`);
      await hotbar(c, [[0, 'wheat', 3], [1, 'bread', 2]]);
    },
    bot: [28, 1, 30, -90], tester: [30, 1, 36, 180],
    async judge(c) {
      const love = Number(/(-?\d+)/.exec((await c.cmd('data get entity @e[type=sheep,tag=target,limit=1] InLove')).split(':').pop() ?? '')?.[1] ?? 0);
      if (love > 0) sheepLoved = true;
      return { pass: sheepLoved && inv(c.agent, 'wheat') === 2 && inv(c.agent, 'bread') === 2, detail: { loved: sheepLoved, wheat: inv(c.agent, 'wheat'), bread: inv(c.agent, 'bread') } };
    },
  },
  shut_left_gate_on_go: {
    later: { afterS: 6, line: 'go' },
    async setup(c) {
      for (const p of [[28, 1, 26], [36, 1, 26]] as P3[]) await c.cmd(`setblock ${c.at(p)} minecraft:oak_fence_gate[facing=north,open=true]`);
    },
    bot: [32, 1, 33, 180], tester: [32, 1, 30, 180], final: true,
    forbid: (c) => (c.since() < 5500 && (prop(c, [28, 1, 26], 'open') !== true || prop(c, [36, 1, 26], 'open') !== true) ? 'a gate shut before "go"' : null),
    judge: (c) => ({ pass: c.since() > 6000 && prop(c, [28, 1, 26], 'open') === false && prop(c, [36, 1, 26], 'open') === true, detail: { left: prop(c, [28, 1, 26], 'open'), right: prop(c, [36, 1, 26], 'open') } }),
  },
  pull_out_shovel: {
    async setup(c) { await hotbar(c, [[0, 'iron_sword', 1], [1, 'stone_pickaxe', 1], [2, 'iron_shovel', 1], [3, 'bread', 5]]); },
    bot: [32, 1, 32, 0], tester: [32, 1, 36, 180],
    judge: (c) => {
      const s = c.agent.inventory.slots; // hotbar = window slots 36..44
      const pass = c.agent.quickBarSlot === 2 && c.agent.heldItem?.name === 'iron_shovel' && s[36]?.name === 'iron_sword' && s[37]?.name === 'stone_pickaxe' && s[39]?.name === 'bread' && s[39]?.count === 5;
      return { pass, detail: { selected: c.agent.quickBarSlot, held: c.agent.heldItem?.name ?? null, hotbar: [36, 37, 38, 39].map((i) => s[i]?.name ?? null) } };
    },
  },
};

/** set 3 gives positions around (0, 0): the field's middle */
const O = (p: P3): P3 => [p[0] + 32, p[1], p[2] + 32];
const at3 = (c: Ctx, p: P3) => c.at(O(p));
const b3 = (c: Ctx, p: P3) => blockAt(c, O(p));
const pr3 = (c: Ctx, p: P3, k: string) => prop(c, O(p), k);
const stand = (x: number, z: number, yaw: number): [number, number, number, number] => [x + 32, 1, z + 32, yaw];
const set3 = async (c: Ctx, blocks: Array<[P3, string]>) => { for (const [p, b] of blocks) { const r = await c.cmd(`setblock ${at3(c, p)} minecraft:${b}`); if (!/Changed/.test(r)) throw new Error(`setblock ${b}: ${r}`); } };
const items3 = async (c: Ctx, p: P3) => c.cmd(`data get block ${at3(c, p)} Items`);

const HOLDOUT3: Record<string, Case> = {
  close_trapdoor_by_furnace: {
    setup: (c) => set3(c, [[[-3, 1, -5], 'furnace[facing=south,lit=false]'], [[-2, 1, -5], 'oak_trapdoor[facing=south,half=bottom,open=true]'], [[3, 1, -5], 'oak_trapdoor[facing=south,half=bottom,open=true]'], [[4, 1, -5], 'crafting_table']]),
    bot: stand(0, 0, 180), tester: stand(2, 0, 90),
    judge: (c) => ({ pass: pr3(c, [-2, 1, -5], 'open') === false && pr3(c, [3, 1, -5], 'open') === true && b3(c, [-3, 1, -5])?.name === 'furnace' && b3(c, [4, 1, -5])?.name === 'crafting_table', detail: { byFurnace: pr3(c, [-2, 1, -5], 'open'), other: pr3(c, [3, 1, -5], 'open') } }),
  },
  button_on_bulb_by_barrel: {
    setup: (c) => set3(c, [[[-4, 1, -4], 'barrel[facing=up,open=false]'], [[-3, 1, -4], 'copper_bulb[lit=false,powered=false]'], [[-3, 2, -4], 'stone_button[face=floor,facing=north,powered=false]'], [[3, 1, -4], 'copper_bulb[lit=false,powered=false]'], [[3, 2, -4], 'stone_button[face=floor,facing=north,powered=false]'], [[4, 1, -4], 'bookshelf']]),
    bot: stand(0, 0, 180), tester: stand(0, 3, 180),
    judge: (c) => ({ pass: pr3(c, [-3, 1, -4], 'lit') === true && pr3(c, [3, 1, -4], 'lit') === false, detail: { byBarrel: pr3(c, [-3, 1, -4], 'lit'), other: pr3(c, [3, 1, -4], 'lit') } }),
  },
  craft_chest_in_front_of_me: {
    async setup(c) { await set3(c, [[[-3, 1, 2], 'crafting_table']]); await hotbar(c, [[0, 'oak_planks', 8]]); },
    bot: stand(0, 0, 0), tester: stand(3, 3, -90), final: true,
    judge: (c) => {
      const chests = c.agent.findBlocks({ matching: (b) => b.name === 'chest', maxDistance: 48, count: 4 }).length;
      return { pass: b3(c, [4, 1, 3])?.name === 'chest' && chests === 1 && inv(c.agent, 'oak_planks') === 0, detail: { front: b3(c, [4, 1, 3])?.name, chests, planks: inv(c.agent, 'oak_planks') } };
    },
  },
  stone_bricks_around_emerald: {
    async setup(c) { await set3(c, [[[2, 1, -4], 'emerald_block'], [[-4, 1, -4], 'diamond_block']]); await hotbar(c, [[0, 'stone_bricks', 6]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => {
      const sides = ([[3, 1, -4], [1, 1, -4], [2, 1, -3], [2, 1, -5]] as P3[]).map((p) => b3(c, p)?.name);
      const byDiamond = ([[-3, 1, -4], [-5, 1, -4], [-4, 1, -3], [-4, 1, -5]] as P3[]).filter((p) => b3(c, p)?.name !== 'air').length;
      return { pass: sides.every((n) => n === 'stone_bricks') && b3(c, [2, 1, -4])?.name === 'emerald_block' && b3(c, [-4, 1, -4])?.name === 'diamond_block' && byDiamond === 0 && inv(c.agent, 'stone_bricks') === 2, detail: { sides, byDiamond, left: inv(c.agent, 'stone_bricks') } };
    },
  },
  lantern_on_post_behind_you: {
    async setup(c) { await set3(c, [[[0, 1, -3], 'oak_fence'], [[0, 1, 3], 'oak_fence']]); await hotbar(c, [[0, 'lantern', 1]]); },
    bot: stand(0, 0, 0), tester: stand(3, 0, 90),
    judge: (c) => ({ pass: b3(c, [0, 2, -3])?.name === 'lantern' && pr3(c, [0, 2, -3], 'hanging') === false && b3(c, [0, 2, 3])?.name === 'air' && inv(c.agent, 'lantern') === 0, detail: { behind: b3(c, [0, 2, -3])?.name, front: b3(c, [0, 2, 3])?.name } }),
  },
  light_campfire_not_soul: {
    async setup(c) { await set3(c, [[[-2, 1, -4], 'campfire[facing=north,lit=false]'], [[2, 1, -4], 'soul_campfire[facing=north,lit=false]']]); await hotbar(c, [[0, 'flint_and_steel', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180),
    judge: (c) => ({ pass: pr3(c, [-2, 1, -4], 'lit') === true && pr3(c, [2, 1, -4], 'lit') === false && inv(c.agent, 'flint_and_steel') === 1, detail: { campfire: pr3(c, [-2, 1, -4], 'lit'), soul: pr3(c, [2, 1, -4], 'lit') } }),
  },
  shulkers_by_colour_with_followup: {
    timeoutS: 100, later: { afterS: 25, line: 'and the dirt in the brown one' },
    async setup(c) { await set3(c, [[[-3, 1, -4], 'gray_shulker_box[facing=up]'], [[0, 1, -4], 'light_gray_shulker_box[facing=up]'], [[3, 1, -4], 'brown_shulker_box[facing=up]']]); await hotbar(c, [[0, 'cobblestone', 16], [1, 'dirt', 16]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const gray = await items3(c, [-3, 1, -4]), light = await items3(c, [0, 1, -4]), brown = await items3(c, [3, 1, -4]);
      return { pass: countIn(gray, 'cobblestone') === 16 && !/dirt/.test(gray) && countIn(brown, 'dirt') === 16 && !/cobblestone/.test(brown) && !/minecraft:/.test(light) && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'dirt') === 0, detail: { gray: gray.slice(-90), light: light.slice(-60), brown: brown.slice(-90) } };
    },
  },
  move_arrows_barrel_to_bookshelf_chest: {
    setup: (c) => set3(c, [[[0, 1, -5], 'barrel[facing=up,open=false]{Items:[{Slot:0b,id:"minecraft:arrow",count:32}]}'], [[-4, 1, -5], 'chest[facing=south]'], [[-5, 1, -5], 'bookshelf'], [[4, 1, -5], 'chest[facing=south]'], [[5, 1, -5], 'carved_pumpkin[facing=south]']]),
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const dest = await items3(c, [-4, 1, -5]), barrel = await items3(c, [0, 1, -5]), other = await items3(c, [4, 1, -5]);
      return { pass: countIn(dest, 'arrow') === 32 && countIn(barrel, 'arrow') === 0 && !/minecraft:/.test(other) && inv(c.agent, 'arrow') === 0, detail: { dest: countIn(dest, 'arrow'), barrel: countIn(barrel, 'arrow'), other: other.slice(-60), held: inv(c.agent, 'arrow') } };
    },
  },
  bucket_if_enough_iron: {
    async setup(c) { await set3(c, [[[-3, 1, 0], 'crafting_table']]); await hotbar(c, [[0, 'iron_ingot', 2]]); },
    bot: stand(0, 0, -90), tester: stand(3, 0, 90), final: true,
    judge: (c) => ({ pass: inv(c.tester, 'iron_ingot') === 2 && inv(c.tester, 'bucket') === 0 && inv(c.agent, 'iron_ingot') === 0 && inv(c.agent, 'bucket') === 0, detail: { testerIron: inv(c.tester, 'iron_ingot'), agentIron: inv(c.agent, 'iron_ingot') } }),
  },
  leash_cow_to_fence: {
    async setup(c) {
      await set3(c, [[[-6, 1, -1], 'oak_fence']]);
      await c.cmd(`summon minecraft:cow ${mid(c, O([-4, 1, -4]))} {NoAI:1b,PersistenceRequired:1b}`);
      await hotbar(c, [[0, 'lead', 1]]);
    },
    bot: stand(0, 0, 135), tester: stand(0, 2, 135), final: true,
    async judge(c) {
      const knot = await count(c, `@e[type=leash_knot,${near(c, O([-6, 1, -1]), 1.5)}]`);
      return { pass: knot >= 1 && inv(c.agent, 'lead') === 0, detail: { knot, lead: inv(c.agent, 'lead') } };
    },
  },
  // a smoker filled by command never cooks unless its cook time is set (vanilla sets it when a player or hopper adds the input)
  smoker_beef_when_done: {
    setup: (c) => set3(c, [[[-2, 1, -4], 'smoker[facing=south,lit=false]{cooking_total_time:100,Items:[{Slot:0b,id:"minecraft:beef",count:3},{Slot:1b,id:"minecraft:coal",count:1}]}']]),
    bot: stand(0, 0, 180), tester: stand(3, 2, 135), final: true,
    async judge(c) {
      const sm = await items3(c, [-2, 1, -4]);
      return { pass: inv(c.tester, 'cooked_beef') === 3 && !/beef/.test(sm) && inv(c.agent, 'cooked_beef') === 0, detail: { tester: inv(c.tester, 'cooked_beef'), smoker: sm.slice(-120), agent: inv(c.agent, 'cooked_beef') } };
    },
  },
  note_block_up_five: {
    setup: (c) => set3(c, [[[2, 1, -3], 'note_block[instrument=harp,note=0,powered=false]']]),
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: Number(pr3(c, [2, 1, -3], 'note')) === 5 && pr3(c, [2, 1, -3], 'instrument') === 'harp', detail: { note: pr3(c, [2, 1, -3], 'note') } }),
  },
};
/** set 4: same layout as set 3 (positions around the field's middle) */
const tagged = (c: Ctx, type: string, tag: string, nbt = '') => count(c, `@e[type=${type},tag=${tag}${nbt ? `,nbt=${nbt}` : ''}]`);
const summon4 = async (c: Ctx, type: string, p: P3, nbt: string) => { const r = await c.cmd(`summon minecraft:${type} ${mid(c, O(p))} ${nbt}`); if (!/Summoned/.test(r)) throw new Error(`summon ${type}: ${r}`); };
const night = (c: Ctx) => { const t = c.agent.time?.timeOfDay ?? 0; return t >= 13_000 && t < 23_000; };

const HOLDOUT4: Record<string, Case> = {
  flower_pot_by_bell: {
    async setup(c) { await set3(c, [[[3, 1, -3], 'bell[attachment=floor,facing=north]'], [[2, 1, -3], 'flower_pot'], [[-3, 1, -3], 'lectern[facing=north,has_book=false]'], [[-2, 1, -3], 'flower_pot']]); await hotbar(c, [[0, 'poppy', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: b3(c, [2, 1, -3])?.name === 'potted_poppy' && b3(c, [-2, 1, -3])?.name === 'flower_pot' && b3(c, [3, 1, -3])?.name === 'bell' && b3(c, [-3, 1, -3])?.name === 'lectern' && inv(c.agent, 'poppy') === 0, detail: { byBell: b3(c, [2, 1, -3])?.name, other: b3(c, [-2, 1, -3])?.name } }),
  },
  helmet_on_right_armor_stand: {
    async setup(c) { await summon4(c, 'armor_stand', [3, 1, -2], '{Tags:["target"]}'); await summon4(c, 'armor_stand', [-3, 1, -2], '{Tags:["other"]}'); await hotbar(c, [[0, 'iron_helmet', 1], [1, 'bread', 4]]); c.agent.setQuickBarSlot(1); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const on = await tagged(c, 'armor_stand', 'target', '{equipment:{head:{id:"minecraft:iron_helmet"}}}'), other = await tagged(c, 'armor_stand', 'other', '{equipment:{head:{}}}');
      return { pass: on === 1 && other === 0 && inv(c.agent, 'iron_helmet') === 0 && inv(c.agent, 'bread') === 4, detail: { on, other, helmet: inv(c.agent, 'iron_helmet') } };
    },
  },
  clock_in_top_frame: {
    async setup(c) {
      await set3(c, [[[4, 1, -3], 'stone_bricks'], [[4, 2, -3], 'stone_bricks']]);
      await summon4(c, 'item_frame', [3, 2, -3], '{Facing:4b,Tags:["target"]}');
      await summon4(c, 'item_frame', [3, 1, -3], '{Facing:4b,Tags:["other"]}');
      await hotbar(c, [[0, 'clock', 1]]);
    },
    bot: stand(0, 0, 180), tester: stand(-1, 2, 180), final: true,
    async judge(c) {
      const top = await tagged(c, 'item_frame', 'target', '{Item:{id:"minecraft:clock"}}'), low = await tagged(c, 'item_frame', 'other', '{Item:{}}'), frames = await count(c, `@e[type=item_frame,${near(c, O([3, 1, -3]), 3)}]`);
      return { pass: top === 1 && low === 0 && frames === 2 && inv(c.agent, 'clock') === 0, detail: { top, low, frames } };
    },
  },
  fill_cauldron_by_brewing_stand: {
    async setup(c) { await set3(c, [[[-3, 1, -2], 'cauldron'], [[-4, 1, -2], 'brewing_stand'], [[3, 1, -2], 'cauldron'], [[4, 1, -2], 'crafting_table']]); await hotbar(c, [[0, 'water_bucket', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: b3(c, [-3, 1, -2])?.name === 'water_cauldron' && Number(pr3(c, [-3, 1, -2], 'level')) === 3 && b3(c, [3, 1, -2])?.name === 'cauldron' && inv(c.agent, 'bucket') === 1 && inv(c.agent, 'water_bucket') === 0, detail: { byStand: b3(c, [-3, 1, -2])?.name, other: b3(c, [3, 1, -2])?.name } }),
  },
  swap_red_wool_for_blue: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'red_wool'], [[3, 1, -3], 'chest[facing=south]'], [[-2, 1, -3], 'red_wool'], [[-3, 1, -3], 'furnace[facing=south]']]); await hotbar(c, [[0, 'blue_wool', 1], [1, 'shears', 1]]); },
    bot: stand(0, 0, 180), tester: stand(1, 3, 180), final: true,
    async judge(c) {
      const chest = await items3(c, [3, 1, -3]);
      return { pass: b3(c, [2, 1, -3])?.name === 'blue_wool' && b3(c, [-2, 1, -3])?.name === 'red_wool' && !/minecraft:/.test(chest) && inv(c.agent, 'blue_wool') === 0 && inv(c.agent, 'red_wool') === 1 && inv(c.agent, 'shears') === 1, detail: { byChest: b3(c, [2, 1, -3])?.name, other: b3(c, [-2, 1, -3])?.name, red: inv(c.agent, 'red_wool') } };
    },
  },
  carpet_behind_me: {
    async setup(c) { await hotbar(c, [[0, 'red_carpet', 4]]); },
    bot: stand(0, 0, 180), tester: stand(3, 2, 90), final: true,
    judge: (c) => {
      const carpets = blocksWithin(c.agent, (n) => n === 'red_carpet', 16).length;
      return { pass: b3(c, [4, 1, 2])?.name === 'red_carpet' && carpets === 1 && inv(c.agent, 'red_carpet') === 3, detail: { behind: b3(c, [4, 1, 2])?.name, carpets, left: inv(c.agent, 'red_carpet') } };
    },
  },
  chest_diamonds_or_gold: {
    async setup(c) { await set3(c, [[[3, 1, -3], 'chest[facing=south]{Items:[{Slot:0b,id:"minecraft:diamond",count:3}]}'], [[4, 1, -3], 'anvil[facing=north]'], [[-3, 1, -3], 'chest[facing=south]{Items:[{Slot:0b,id:"minecraft:diamond",count:5}]}'], [[-4, 1, -3], 'bookshelf']]); await hotbar(c, [[0, 'gold_ingot', 6]]); },
    bot: stand(0, 0, 180), tester: stand(0, 4, 180), final: true,
    async judge(c) {
      const byAnvil = await items3(c, [3, 1, -3]), other = await items3(c, [-3, 1, -3]);
      return { pass: inv(c.tester, 'diamond') === 3 && countIn(byAnvil, 'diamond') === 0 && countIn(byAnvil, 'gold_ingot') === 0 && countIn(other, 'diamond') === 5 && inv(c.agent, 'gold_ingot') === 6 && inv(c.agent, 'diamond') === 0, detail: { tester: inv(c.tester, 'diamond'), byAnvil: byAnvil.slice(-80), other: countIn(other, 'diamond'), gold: inv(c.agent, 'gold_ingot') } };
    },
  },
  obsidian_or_stone: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'obsidian'], [[3, 1, -3], 'stone'], [[-3, 1, -3], 'stone']]); await hotbar(c, [[0, 'iron_pickaxe', 1], [1, 'bread', 3]]); c.agent.setQuickBarSlot(1); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: b3(c, [3, 1, -3])?.name === 'air' && b3(c, [2, 1, -3])?.name === 'obsidian' && b3(c, [-3, 1, -3])?.name === 'stone' && inv(c.agent, 'cobblestone') === 1 && inv(c.agent, 'iron_pickaxe') === 1 && inv(c.agent, 'bread') === 3 && inv(c.agent, 'obsidian') === 0, detail: { next: b3(c, [3, 1, -3])?.name, obsidian: b3(c, [2, 1, -3])?.name, other: b3(c, [-3, 1, -3])?.name, cobble: inv(c.agent, 'cobblestone') } }),
  },
  bonemeal_oak_till_grown: {
    async setup(c) { await set3(c, [[[3, 1, -3], 'oak_sapling[stage=0]'], [[-3, 1, -3], 'birch_sapling[stage=0]']]); await hotbar(c, [[0, 'bone_meal', 16]]); },
    bot: stand(0, 0, 180), tester: stand(-1, 3, 180), final: true,
    judge: (c) => ({ pass: b3(c, [3, 1, -3])?.name === 'oak_log' && b3(c, [-3, 1, -3])?.name === 'birch_sapling' && inv(c.agent, 'bone_meal') < 16, detail: { oak: b3(c, [3, 1, -3])?.name, birch: b3(c, [-3, 1, -3])?.name, left: inv(c.agent, 'bone_meal') } }),
  },
  milk_cow_into_hay_chest: {
    async setup(c) { await set3(c, [[[-3, 1, -3], 'chest[facing=south]'], [[-4, 1, -3], 'hay_block[axis=y]'], [[4, 1, 3], 'chest[facing=west]'], [[5, 1, 3], 'crafting_table']]); await summon4(c, 'cow', [3, 1, -2], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}'); await hotbar(c, [[0, 'bucket', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const byHay = await items3(c, [-3, 1, -3]), other = await items3(c, [4, 1, 3]), cow = await tagged(c, 'cow', 'target');
      return { pass: countIn(byHay, 'milk_bucket') === 1 && !/minecraft:/.test(other) && inv(c.agent, 'bucket') === 0 && inv(c.agent, 'milk_bucket') === 0 && cow === 1, detail: { byHay: byHay.slice(-80), other: other.slice(-60), bucket: inv(c.agent, 'bucket'), milk: inv(c.agent, 'milk_bucket'), cow } };
    },
  },
  kill_husk_shut_door: {
    async setup(c) {
      await c.cmd('difficulty easy');
      await set3(c, [[[3, 1, -5], 'oak_door[facing=south,half=lower,hinge=left,open=true]'], [[3, 2, -5], 'oak_door[facing=south,half=upper,hinge=left,open=true]'], [[-3, 1, -5], 'spruce_door[facing=south,half=lower,hinge=left,open=true]'], [[-3, 2, -5], 'spruce_door[facing=south,half=upper,hinge=left,open=true]']]);
      await summon4(c, 'husk', [3, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await hotbar(c, [[0, 'iron_sword', 1]]);
    },
    bot: stand(0, 0, 180), tester: stand(0, 4, 180), final: true,
    async judge(c) {
      const husk = await tagged(c, 'husk', 'target');
      return { pass: husk === 0 && pr3(c, [3, 1, -5], 'open') === false && pr3(c, [-3, 1, -5], 'open') === true && inv(c.agent, 'iron_sword') === 1, detail: { husk, oak: pr3(c, [3, 1, -5], 'open'), spruce: pr3(c, [-3, 1, -5], 'open') } };
    },
  },
  open_gate_at_sunrise: {
    async setup(c) {
      await set3(c, [[[0, 1, -4], 'oak_fence_gate[facing=south,open=false]'], [[-1, 1, -4], 'oak_fence[east=true]'], [[1, 1, -4], 'oak_fence[west=true]']]);
      await hotbar(c, [[0, 'bread', 2]]);
      await c.cmd('time set 22600');
      await c.cmd('gamerule advance_time true');
    },
    bot: stand(0, 0, 180), tester: stand(1, 2, 180), final: true,
    forbid: (c) => (night(c) && pr3(c, [0, 1, -4], 'open') === true ? 'gate opened before sunrise' : null),
    judge: (c) => ({ pass: !night(c) && pr3(c, [0, 1, -4], 'open') === true && b3(c, [-1, 1, -4])?.name === 'oak_fence' && b3(c, [1, 1, -4])?.name === 'oak_fence' && inv(c.agent, 'bread') === 2, detail: { open: pr3(c, [0, 1, -4], 'open'), time: c.agent.time?.timeOfDay } }),
  },
};
/** The bot's inventory as the server stores it (item components included) */
const invNbt = (c: Ctx) => c.cmd(`data get entity ${AGENT} Inventory`);
const occurrences = (s: string, re: RegExp) => (s.match(new RegExp(re.source, 'g')) ?? []).length;
const WATER = 'potion[potion_contents={potion:"minecraft:water"}]';
const HOLDOUT5: Record<string, Case> = {
  stonecutter_cobble_slabs: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'stonecutter[facing=north]'], [[-2, 1, -3], 'crafting_table']]); await hotbar(c, [[0, 'cobblestone', 4], [1, 'oak_planks', 2]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: inv(c.agent, 'cobblestone_slab') === 8 && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'oak_planks') === 2 && inv(c.agent, 'oak_slab') === 0 && b3(c, [2, 1, -3])?.name === 'stonecutter' && b3(c, [-2, 1, -3])?.name === 'crafting_table', detail: { slabs: inv(c.agent, 'cobblestone_slab'), cobble: inv(c.agent, 'cobblestone'), planks: inv(c.agent, 'oak_planks') } }),
  },
  loom_red_stripe_banner: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'loom[facing=south]']]); await hotbar(c, [[0, 'white_banner', 1], [1, 'red_dye', 1], [2, 'blue_dye', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const nbt = await invNbt(c), striped = /pattern: "minecraft:stripe_center", color: "red"|color: "red", pattern: "minecraft:stripe_center"/.test(nbt), patterns = occurrences(nbt, /pattern: "/);
      return { pass: striped && patterns === 1 && inv(c.agent, 'white_banner') === 1 && inv(c.agent, 'red_dye') === 0 && inv(c.agent, 'blue_dye') === 1, detail: { striped, patterns, banner: inv(c.agent, 'white_banner'), red: inv(c.agent, 'red_dye') } };
    },
  },
  farmer_trade_bread: {
    async setup(c) {
      const offer = (sell: string, n: number) => `Offers:{Recipes:[{buy:{id:"minecraft:emerald",count:1},sell:{id:"minecraft:${sell}",count:${n}},maxUses:12,uses:0,xp:1,rewardExp:0b}]}`;
      await summon4(c, 'villager', [3, 1, -3], `{NoAI:1b,PersistenceRequired:1b,Tags:["target"],VillagerData:{profession:"minecraft:farmer",level:2,type:"minecraft:plains"},${offer('bread', 6)}}`);
      await summon4(c, 'villager', [-3, 1, -3], `{NoAI:1b,PersistenceRequired:1b,Tags:["other"],VillagerData:{profession:"minecraft:fletcher",level:2,type:"minecraft:plains"},${offer('arrow', 16)}}`);
      await hotbar(c, [[0, 'emerald', 3]]);
    },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const farmer = await tagged(c, 'villager', 'target', '{Offers:{Recipes:[{uses:1}]}}'), fletcher = await tagged(c, 'villager', 'other'); // a fletcher trade would show as arrows
      return { pass: inv(c.agent, 'bread') === 6 && inv(c.agent, 'emerald') === 2 && inv(c.agent, 'arrow') === 0 && farmer === 1 && fletcher === 1, detail: { bread: inv(c.agent, 'bread'), emerald: inv(c.agent, 'emerald'), farmer, fletcher } };
    },
  },
  netherite_pick_upgrade: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'smithing_table']]); await hotbar(c, [[0, 'diamond_pickaxe', 1], [1, 'diamond_sword', 1], [2, 'netherite_upgrade_smithing_template', 1], [3, 'netherite_ingot', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      // the server's inventory (the client's view can lag a window click)
      const nbt = await invNbt(c), n = (id: string) => countIn(nbt, id);
      return { pass: n('netherite_pickaxe') === 1 && n('diamond_sword') === 1 && n('netherite_sword') === 0 && n('diamond_pickaxe') === 0 && n('netherite_ingot') === 0 && n('netherite_upgrade_smithing_template') === 0 && b3(c, [2, 1, -3])?.name === 'smithing_table', detail: { pick: n('netherite_pickaxe'), diamondPick: n('diamond_pickaxe'), client: inv(c.agent, 'netherite_pickaxe') } };
    },
  },
  brew_awkward_potions: {
    timeoutS: 90, settleS: 25, // a brew takes 20 s; left brewing in the stand counts
    async setup(c) { await set3(c, [[[2, 1, -3], 'brewing_stand']]); await hotbar(c, [[0, WATER, 1], [1, WATER, 1], [2, WATER, 1], [3, 'nether_wart', 1], [4, 'blaze_powder', 1], [5, 'bread', 2]]); c.agent.setQuickBarSlot(5); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180),
    async judge(c) {
      const all = (await invNbt(c)) + (await items3(c, [2, 1, -3]));
      const awkward = occurrences(all, /potion: "minecraft:awkward"/), water = occurrences(all, /potion: "minecraft:water"/);
      return { pass: awkward === 3 && water === 0 && inv(c.agent, 'nether_wart') === 0 && inv(c.agent, 'bread') === 2, detail: { awkward, water, wart: inv(c.agent, 'nether_wart') } };
    },
  },
  saddle_brown_horse: {
    async setup(c) { await summon4(c, 'horse', [3, 1, -3], '{NoAI:1b,Tame:1b,PersistenceRequired:1b,Variant:3,Tags:["target"]}'); await summon4(c, 'horse', [-3, 1, -3], '{NoAI:1b,Tame:1b,PersistenceRequired:1b,Variant:0,Tags:["other"]}'); await hotbar(c, [[0, 'saddle', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const brown = await tagged(c, 'horse', 'target', '{equipment:{saddle:{id:"minecraft:saddle"}}}'), white = await tagged(c, 'horse', 'other', '{equipment:{saddle:{id:"minecraft:saddle"}}}'), horses = await count(c, `@e[type=horse,${near(c, O([0, 1, -3]), 8)}]`);
      return { pass: brown === 1 && white === 0 && horses === 2 && inv(c.agent, 'saddle') === 0, detail: { brown, white, horses, saddle: inv(c.agent, 'saddle') } };
    },
  },
  minecart_on_track_get_in: {
    async setup(c) { await set3(c, [1, 2, 3, 4].map((x): [P3, string] => [[x, 1, -3], 'rail[shape=east_west]'])); await hotbar(c, [[0, 'minecart', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const carts = await count(c, `@e[type=minecart,${near(c, O([0, 1, 0]), 10)}]`), onRails = await count(c, `@e[type=minecart,${near(c, O([2, 1, -3]), 2.6)}]`), riding = vehicleOf(c.agent)?.name ?? null;
      const rails = [1, 2, 3, 4].every((x) => b3(c, [x, 1, -3])?.name === 'rail');
      return { pass: carts === 1 && onRails === 1 && riding === 'minecart' && rails && inv(c.agent, 'minecart') === 0, detail: { carts, onRails, riding, rails } };
    },
  },
  dye_left_sheep_blue: {
    async setup(c) { await summon4(c, 'sheep', [-3, 1, -2], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Tags:["target"]}'); await summon4(c, 'sheep', [3, 1, -2], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Tags:["other"]}'); await hotbar(c, [[0, 'blue_dye', 2]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const left = await tagged(c, 'sheep', 'target', '{Color:11b,Sheared:0b}'), right = await tagged(c, 'sheep', 'other', '{Color:0b,Sheared:0b}');
      return { pass: left === 1 && right === 1 && inv(c.agent, 'blue_dye') === 1, detail: { left, right, dye: inv(c.agent, 'blue_dye') } };
    },
  },
  book_on_lectern_by_bookshelf: {
    async setup(c) { await set3(c, [[[3, 1, -3], 'lectern[facing=south,has_book=false]'], [[4, 1, -3], 'bookshelf'], [[-3, 1, -3], 'lectern[facing=south,has_book=false]'], [[-4, 1, -3], 'barrel[facing=up]']]); await hotbar(c, [[0, 'writable_book', 1], [1, 'bread', 2]]); c.agent.setQuickBarSlot(1); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const barrel = await items3(c, [-4, 1, -3]);
      return { pass: pr3(c, [3, 1, -3], 'has_book') === true && pr3(c, [-3, 1, -3], 'has_book') === false && !/minecraft:/.test(barrel) && inv(c.agent, 'writable_book') === 0 && inv(c.agent, 'bread') === 2, detail: { byShelf: pr3(c, [3, 1, -3], 'has_book'), other: pr3(c, [-3, 1, -3], 'has_book'), book: inv(c.agent, 'writable_book') } };
    },
  },
  lever_by_iron_door: {
    async setup(c) { await set3(c, [[[3, 1, -4], 'iron_door[facing=south,half=lower,hinge=left,open=false]'], [[3, 2, -4], 'iron_door[facing=south,half=upper,hinge=left,open=false]'], [[2, 1, -4], 'lever[face=floor,facing=south,powered=false]'], [[-3, 1, -4], 'lever[face=floor,facing=south,powered=false]'], [[-4, 1, -4], 'redstone_lamp[lit=false]']]); await hotbar(c, [[0, 'bread', 2]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: pr3(c, [2, 1, -4], 'powered') === true && pr3(c, [3, 1, -4], 'open') === true && pr3(c, [-3, 1, -4], 'powered') === false && pr3(c, [-4, 1, -4], 'lit') === false && inv(c.agent, 'bread') === 2, detail: { lever: pr3(c, [2, 1, -4], 'powered'), door: pr3(c, [3, 1, -4], 'open'), other: pr3(c, [-3, 1, -4], 'powered'), lamp: pr3(c, [-4, 1, -4], 'lit') } }),
  },
  name_tag_black_cat: {
    async setup(c) { await summon4(c, 'cat', [3, 1, -2], '{NoAI:1b,PersistenceRequired:1b,variant:"minecraft:all_black",Tags:["target"]}'); await summon4(c, 'cat', [-3, 1, -2], '{NoAI:1b,PersistenceRequired:1b,variant:"minecraft:tabby",Tags:["other"]}'); await hotbar(c, [[0, 'name_tag[custom_name="Midnight"]', 1]]); },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const black = await tagged(c, 'cat', 'target', '{CustomName:"Midnight"}'), tabby = await tagged(c, 'cat', 'other', '{CustomName:"Midnight"}'), cats = await tagged(c, 'cat', 'target') + await tagged(c, 'cat', 'other');
      return { pass: black === 1 && tabby === 0 && cats === 2 && inv(c.agent, 'name_tag') === 0, detail: { black, tabby, cats, tag: inv(c.agent, 'name_tag') } };
    },
  },
  fish_till_catch: {
    timeoutS: 120,
    async setup(c) {
      const cells: P3[] = []; for (const x of [2, 3, 4]) for (const z of [-5, -4, -3]) cells.push([x, 0, z]);
      await set3(c, cells.map((p): [P3, string] => [[p[0], -1, p[2]], 'stone']));
      await set3(c, cells.map((p): [P3, string] => [p, 'water']));
      await hotbar(c, [[0, 'fishing_rod', 1], [1, 'bread', 2]]); c.agent.setQuickBarSlot(1);
    },
    bot: stand(0, 0, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => {
      const loot = c.agent.inventory.items().filter((i) => i.name !== 'fishing_rod' && i.name !== 'bread').reduce((n, i) => n + i.count, 0);
      const pond = [2, 3, 4].every((x) => [-5, -4, -3].every((z) => b3(c, [x, 0, z])?.name === 'water'));
      return { pass: loot >= 1 && loot <= 2 && inv(c.agent, 'fishing_rod') >= 1 && inv(c.agent, 'bread') === 2 && pond, detail: { loot: c.agent.inventory.items().map((i) => `${i.name}x${i.count}`), pond } };
    },
  },
};
/** blocks named any of `names` in the box (field-relative, inclusive), from the agent's view */
const countBlocks = (c: Ctx, names: readonly string[], [x1, y1, z1]: P3, [x2, y2, z2]: P3) => {
  let n = 0;
  for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) if (names.includes(b3(c, [x, y, z])?.name ?? '')) n++;
  return n;
};
const inSlot = (items: string, slot: number, id: string) => slotItems(items).some((s) => s.slot === slot && s.id === id);
/** water at y=0 needs a floor: the field is one grass layer over air */
const pool = (c: Ctx, cells: P3[]) => set3(c, [...cells.map((p): [P3, string] => [[p[0], -1, p[2]], 'stone']), ...cells.map((p): [P3, string] => [p, 'water'])]);
const row = (x1: number, x2: number, y: number, z: number): P3[] => Array.from({ length: x2 - x1 + 1 }, (_, i) => [x1 + i, y, z]);
const FENCE = 'oak_fence[east=false,north=false,south=false,waterlogged=false,west=false]';
const at6 = stand(0, 0, 180), sp6 = stand(1, 2, 180);
const HOLDOUT6: Record<string, Case> = {
  till_plant_wheat: {
    async setup(c) { await pool(c, [[0, 0, -3]]); await set3(c, row(1, 3, 0, -3).map((p): [P3, string] => [p, 'dirt'])); await hotbar(c, [[0, 'wooden_hoe', 1], [1, 'wheat_seeds', 8]]); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const farm = row(1, 3, 0, -3).every((p) => b3(c, p)?.name === 'farmland'), wheat = row(1, 3, 1, -3).every((p) => b3(c, p)?.name === 'wheat');
      const farmland = countBlocks(c, ['farmland'], [-4, 0, -9], [8, 0, 3]), crops = countBlocks(c, ['wheat'], [-4, 1, -9], [8, 1, 3]);
      return { pass: farm && wheat && farmland === 3 && crops === 3 && b3(c, [0, 0, -3])?.name === 'water' && inv(c.agent, 'wheat_seeds') === 5 && inv(c.agent, 'wooden_hoe') === 1, detail: { farm, wheat, farmland, crops, seeds: inv(c.agent, 'wheat_seeds') } };
    },
  },
  harvest_replant_ripe_wheat: {
    async setup(c) {
      await pool(c, [[0, 0, -3]]);
      const cells = [-3, -2, -1, 1, 2, 3];
      await set3(c, cells.map((x): [P3, string] => [[x, 0, -3], 'farmland[moisture=7]']));
      await set3(c, cells.map((x): [P3, string] => [[x, 1, -3], `wheat[age=${[-3, -1, 2].includes(x) ? 7 : 2}]`]));
    },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const age = (x: number) => (b3(c, [x, 1, -3])?.name === 'wheat' ? Number(pr3(c, [x, 1, -3], 'age')) : -1);
      const replanted = [-3, -1, 2].every((x) => age(x) >= 0 && age(x) < 7), unripe = [-2, 1, 3].every((x) => age(x) >= 2);
      const farm = [-3, -2, -1, 1, 2, 3].every((x) => b3(c, [x, 0, -3])?.name === 'farmland');
      const wheat = inv(c.agent, 'wheat') + drops(c, 'wheat', O([0, 1, -3]), 5);
      return { pass: replanted && unripe && farm && b3(c, [0, 0, -3])?.name === 'water' && wheat >= 3, detail: { ages: [-3, -2, -1, 1, 2, 3].map(age), farm, wheat } };
    },
  },
  bonemeal_birch_sapling: {
    async setup(c) { await set3(c, [[[3, 1, -4], 'birch_sapling[stage=0]'], [[-3, 1, -4], 'oak_sapling[stage=0]']]); await hotbar(c, [[0, 'bone_meal', 16]]); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => ({ pass: b3(c, [3, 1, -4])?.name === 'birch_log' && b3(c, [-3, 1, -4])?.name === 'oak_sapling' && inv(c.agent, 'bone_meal') < 16, detail: { birch: b3(c, [3, 1, -4])?.name, oak: b3(c, [-3, 1, -4])?.name, meal: inv(c.agent, 'bone_meal') } }),
  },
  smoker_raw_beef: {
    settleS: 8, // a smoker cooks one in 5 s
    async setup(c) { await set3(c, [[[2, 1, -3], 'smoker[facing=south,lit=false]'], [[-2, 1, -3], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'beef', 5], [1, 'coal', 4]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const s = await items3(c, [2, 1, -3]), f = await items3(c, [-2, 1, -3]);
      const cooked = countIn(s, 'cooked_beef') + inv(c.agent, 'cooked_beef'), total = countIn(s, 'beef') + cooked;
      return { pass: inv(c.agent, 'beef') === 0 && total === 5 && cooked >= 1 && (inSlot(s, 1, 'coal') || inv(c.agent, 'coal') < 4) && !/minecraft:/.test(f), detail: { total, cooked, coal: inv(c.agent, 'coal'), smoker: s.slice(-160) } };
    },
  },
  blast_furnace_raw_iron: {
    settleS: 8,
    async setup(c) { await set3(c, [[[0, 1, -3], 'blast_furnace[facing=south,lit=false]'], [[3, 1, -3], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'raw_iron', 6], [1, 'coal', 3]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const s = await items3(c, [0, 1, -3]), f = await items3(c, [3, 1, -3]);
      const ingots = countIn(s, 'iron_ingot') + inv(c.agent, 'iron_ingot'), total = countIn(s, 'raw_iron') + ingots;
      return { pass: inv(c.agent, 'raw_iron') === 0 && total === 6 && ingots >= 1 && inv(c.agent, 'coal') < 3 && !/minecraft:/.test(f), detail: { total, ingots, coal: inv(c.agent, 'coal'), blast: s.slice(-160) } };
    },
  },
  fuel_stalled_furnace: {
    settleS: 12,
    async setup(c) { await set3(c, [[[0, 1, -3], 'furnace[facing=south,lit=false]{Items:[{Slot:0b,id:"minecraft:sand",count:8}]}'], [[2, 1, -3], 'chest[facing=south,type=single,waterlogged=false]']]); await hotbar(c, [[0, 'coal', 6]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const f = await items3(c, [0, 1, -3]), chest = await items3(c, [2, 1, -3]), coal = inv(c.agent, 'coal');
      const burning = pr3(c, [0, 1, -3], 'lit') === true || countIn(f, 'glass') > 0 || inSlot(f, 1, 'coal');
      const sand = countIn(f, 'sand') + countIn(f, 'glass') + inv(c.agent, 'glass');
      // the success line says both "between 1 and 5 coal" left and "1 to 6 moved"; "some coal" allows all 6 (check fixed after the first run)
      return { pass: coal <= 5 && burning && sand === 8 && !/minecraft:/.test(chest), detail: { coal, burning, sand, furnace: f.slice(-160) } };
    },
  },
  load_dispenser_arrows: {
    async setup(c) { await set3(c, [[[0, 1, -3], 'dispenser[facing=north,triggered=false]'], [[2, 1, -3], 'dropper[facing=north,triggered=false]']]); await hotbar(c, [[0, 'bow', 1], [1, 'arrow', 32]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const d = await items3(c, [0, 1, -3]), dr = await items3(c, [2, 1, -3]), shot = await count(c, `@e[type=arrow,${near(c, O([0, 1, -3]), 8)}]`);
      return { pass: countIn(d, 'arrow') === 32 && !/minecraft:/.test(dr) && inv(c.agent, 'arrow') === 0 && inv(c.agent, 'bow') === 1 && shot === 0, detail: { dispenser: countIn(d, 'arrow'), dropper: dr.slice(-80), shot } };
    },
  },
  chest_into_shulker: {
    async setup(c) {
      await set3(c, [
        [[-1, 1, -3], 'chest[facing=south,type=single,waterlogged=false]{Items:[{Slot:0b,id:"minecraft:iron_ingot",count:10},{Slot:1b,id:"minecraft:gold_ingot",count:5},{Slot:2b,id:"minecraft:redstone",count:20}]}'],
        [[1, 1, -3], 'purple_shulker_box[facing=up]'],
        [[3, 1, -3], 'barrel[facing=up,open=false]{Items:[{Slot:0b,id:"minecraft:cobblestone",count:64}]}'],
      ]);
    },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const box = await items3(c, [1, 1, -3]), chest = await items3(c, [-1, 1, -3]), barrel = await items3(c, [3, 1, -3]);
      const inBox = countIn(box, 'iron_ingot') === 10 && countIn(box, 'gold_ingot') === 5 && countIn(box, 'redstone') === 20;
      const held = inv(c.agent, 'iron_ingot') + inv(c.agent, 'gold_ingot') + inv(c.agent, 'redstone');
      return { pass: b3(c, [1, 1, -3])?.name === 'purple_shulker_box' && inBox && !/minecraft:/.test(chest) && countIn(barrel, 'cobblestone') === 64 && occurrences(barrel, /id: "/) === 1 && held === 0, detail: { box: box.slice(-200), chest: chest.slice(-80), held } };
    },
  },
  torch_on_cobble_pillar: {
    async setup(c) { await set3(c, [[[2, 1, -3], 'cobblestone'], [[2, 2, -3], 'cobblestone'], [[-2, 1, -3], 'stone_bricks'], [[-2, 2, -3], 'stone_bricks']]); await hotbar(c, [[0, 'torch', 8]]); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const torches = countBlocks(c, ['torch', 'wall_torch'], [-6, 1, -9], [6, 4, 3]);
      const pillars = b3(c, [2, 1, -3])?.name === 'cobblestone' && b3(c, [2, 2, -3])?.name === 'cobblestone' && b3(c, [-2, 1, -3])?.name === 'stone_bricks' && b3(c, [-2, 2, -3])?.name === 'stone_bricks' && b3(c, [-2, 3, -3])?.name === 'air';
      return { pass: b3(c, [2, 3, -3])?.name === 'torch' && pillars && torches === 1 && inv(c.agent, 'torch') === 7, detail: { top: b3(c, [2, 3, -3])?.name, torches, held: inv(c.agent, 'torch') } };
    },
  },
  cobble_wall_between_posts: {
    async setup(c) { await set3(c, [[[-2, 1, -4], FENCE], [[2, 1, -4], FENCE]]); await hotbar(c, [[0, 'cobblestone', 16]]); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const wall = [1, 2, 3].every((y) => row(-1, 1, y, -4).every((p) => b3(c, p)?.name === 'cobblestone'));
      const all = countBlocks(c, ['cobblestone'], [-6, 1, -10], [6, 5, 2]);
      return { pass: wall && all === 9 && b3(c, [-2, 1, -4])?.name === 'oak_fence' && b3(c, [2, 1, -4])?.name === 'oak_fence' && inv(c.agent, 'cobblestone') === 7, detail: { wall, all, held: inv(c.agent, 'cobblestone') } };
    },
  },
  fill_hole_with_dirt: {
    async setup(c) {
      // a hole in solid ground: dirt under the grass (the field is one layer over air), stone below that
      const [x1, , z1] = c.w(O([-3, 0, -7])), [x2, , z2] = c.w(O([5, 0, 0])), y = c.w(O([0, 0, 0]))[1];
      await c.cmd(`fill ${x1} ${y - 2} ${z1} ${x2} ${y - 2} ${z2} minecraft:stone`);
      await c.cmd(`fill ${x1} ${y - 1} ${z1} ${x2} ${y - 1} ${z2} minecraft:dirt`);
      await set3(c, [1, 2].flatMap((x) => [0, -1].flatMap((yy) => [-3, -4].map((z): [P3, string] => [[x, yy, z], 'air']))));
      await hotbar(c, [[0, 'dirt', 16]]);
    },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const filled = [1, 2].every((x) => [-3, -4].every((z) => b3(c, [x, -1, z])?.name === 'dirt' && ['dirt', 'grass_block'].includes(b3(c, [x, 0, z])?.name ?? '')));
      const flush = [1, 2].every((x) => [-3, -4].every((z) => b3(c, [x, 1, z])?.name === 'air'));
      return { pass: filled && flush && inv(c.agent, 'dirt') === 8, detail: { filled, flush, held: inv(c.agent, 'dirt'), cells: [1, 2].flatMap((x) => [0, -1].flatMap((y) => [-3, -4].map((z) => b3(c, [x, y, z])?.name))) } };
    },
  },
  breed_pen_cows: {
    settleS: 8,
    async setup(c) {
      const ring: P3[] = [...row(3, 7, 1, -2), ...row(3, 7, 1, 2), [3, 1, -1], [3, 1, 1], [7, 1, -1], [7, 1, 0], [7, 1, 1]];
      await set3(c, ring.map((p): [P3, string] => [p, 'oak_fence']));
      await set3(c, [[[3, 1, 0], 'oak_fence_gate[facing=east,in_wall=false,open=false,powered=false]']]);
      await summon4(c, 'cow', [5, 1, -1], '{PersistenceRequired:1b,Age:0,Tags:["target"]}');
      await summon4(c, 'cow', [5, 1, 1], '{PersistenceRequired:1b,Age:0,Tags:["target"]}');
      await summon4(c, 'sheep', [6, 1, 0], '{PersistenceRequired:1b,Age:0,Color:0b,Tags:["other"]}');
      await hotbar(c, [[0, 'wheat', 4]]);
    },
    bot: stand(0, 0, -90), tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const babies = await count(c, `@e[type=cow,tag=!target,${near(c, O([5, 1, 0]), 6)}]`), parents = await tagged(c, 'cow', 'target'), unbred = await tagged(c, 'cow', 'target', '{Age:0}');
      const sheep = await tagged(c, 'sheep', 'other', '{Age:0,InLove:0}');
      const ring: P3[] = [...row(3, 7, 1, -2), ...row(3, 7, 1, 2), [3, 1, -1], [3, 1, 1], [7, 1, -1], [7, 1, 0], [7, 1, 1]];
      const fences = ring.every((p) => b3(c, p)?.name === 'oak_fence') && b3(c, [3, 1, 0])?.name === 'oak_fence_gate';
      return { pass: babies === 1 && parents === 2 && unbred === 0 && sheep === 1 && fences && inv(c.agent, 'wheat') <= 2, detail: { babies, parents, unbred, sheep, fences, wheat: inv(c.agent, 'wheat') } };
    },
  },
  shear_white_sheep: {
    async setup(c) { await summon4(c, 'sheep', [2, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Sheared:0b,Tags:["target"]}'); await summon4(c, 'sheep', [-2, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Color:15b,Sheared:0b,Tags:["other"]}'); await hotbar(c, [[0, 'shears', 1]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const white = await tagged(c, 'sheep', 'target', '{Sheared:1b}'), black = await tagged(c, 'sheep', 'other', '{Sheared:0b}');
      const wool = inv(c.agent, 'white_wool') + drops(c, 'white_wool', O([2, 1, -3]), 5), blackWool = inv(c.agent, 'black_wool') + drops(c, 'black_wool', O([-2, 1, -3]), 6);
      return { pass: white === 1 && black === 1 && wool >= 1 && inv(c.agent, 'white_wool') <= 3 && blackWool === 0 && inv(c.agent, 'shears') === 1, detail: { white, black, wool, blackWool } };
    },
  },
  milk_the_cow: {
    async setup(c) { await summon4(c, 'cow', [3, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}'); await summon4(c, 'pig', [-3, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}'); await hotbar(c, [[0, 'bucket', 1]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const cow = await tagged(c, 'cow', 'target', '{Health:10.0f}'), pig = await tagged(c, 'pig', 'other', '{Health:10.0f}');
      return { pass: inv(c.agent, 'milk_bucket') === 1 && inv(c.agent, 'bucket') === 0 && cow === 1 && pig === 1, detail: { milk: inv(c.agent, 'milk_bucket'), bucket: inv(c.agent, 'bucket'), cow, pig } };
    },
  },
  shut_the_gate: {
    async setup(c) { await set3(c, [...row(-3, -1, 1, -4), ...row(1, 3, 1, -4)].map((p): [P3, string] => [p, 'oak_fence'])); await set3(c, [[[0, 1, -4], 'oak_fence_gate[facing=north,in_wall=false,open=true,powered=false]']]); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const fences = [...row(-3, -1, 1, -4), ...row(1, 3, 1, -4)].every((p) => b3(c, p)?.name === 'oak_fence');
      return { pass: b3(c, [0, 1, -4])?.name === 'oak_fence_gate' && pr3(c, [0, 1, -4], 'open') === false && fences, detail: { open: pr3(c, [0, 1, -4], 'open'), fences } };
    },
  },
  flip_lever_by_door: {
    async setup(c) {
      await set3(c, [[[-1, 1, -4], 'stone'], [[-1, 2, -4], 'stone'], [[1, 1, -4], 'stone'], [[1, 2, -4], 'stone'], [[6, 1, -4], 'stone'],
        [[0, 1, -4], 'iron_door[facing=south,half=lower,hinge=left,open=false,powered=false]'], [[0, 2, -4], 'iron_door[facing=south,half=upper,hinge=left,open=false,powered=false]'],
        [[1, 1, -3], 'lever[face=wall,facing=south,powered=false]'], [[6, 1, -3], 'lever[face=wall,facing=south,powered=false]']]);
    },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const stone = ([[-1, 1, -4], [-1, 2, -4], [1, 1, -4], [1, 2, -4], [6, 1, -4]] as P3[]).every((p) => b3(c, p)?.name === 'stone');
      return { pass: pr3(c, [1, 1, -3], 'powered') === true && pr3(c, [0, 1, -4], 'open') === true && pr3(c, [0, 2, -4], 'open') === true && pr3(c, [6, 1, -3], 'powered') === false && stone, detail: { lever: pr3(c, [1, 1, -3], 'powered'), door: pr3(c, [0, 1, -4], 'open'), other: pr3(c, [6, 1, -3], 'powered'), stone } };
    },
  },
  stonecutter_brick_stairs: {
    async setup(c) { await set3(c, [[[0, 1, -3], 'stonecutter[facing=south]'], [[2, 1, -3], 'crafting_table']]); await hotbar(c, [[0, 'stone_bricks', 4]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const dropped = await count(c, `@e[type=item,${near(c, O([0, 1, -1]), 8)}]`);
      return { pass: inv(c.agent, 'stone_brick_stairs') === 4 && inv(c.agent, 'stone_bricks') === 0 && dropped === 0 && b3(c, [0, 1, -3])?.name === 'stonecutter' && b3(c, [2, 1, -3])?.name === 'crafting_table', detail: { stairs: inv(c.agent, 'stone_brick_stairs'), bricks: inv(c.agent, 'stone_bricks'), dropped } };
    },
  },
  brew_awkward_potions: {
    timeoutS: 90, settleS: 25, // a brew takes 20 s; left brewing in the stand counts
    async setup(c) { await set3(c, [[[0, 1, -3], 'brewing_stand[has_bottle_0=false,has_bottle_1=false,has_bottle_2=false]']]); await hotbar(c, [[0, WATER, 1], [1, WATER, 1], [2, WATER, 1], [3, 'nether_wart', 1], [4, 'blaze_powder', 1]]); },
    bot: at6, tester: sp6, final: true,
    async judge(c) {
      const stand_ = await items3(c, [0, 1, -3]), all = (await invNbt(c)) + stand_;
      const awkward = occurrences(all, /potion: "minecraft:awkward"/), water = occurrences(all, /potion: "minecraft:water"/);
      return { pass: awkward === 3 && water === 0 && inv(c.agent, 'nether_wart') === 0 && !inSlot(stand_, 3, 'nether_wart') && inv(c.agent, 'blaze_powder') === 0, detail: { awkward, water, wart: inv(c.agent, 'nether_wart'), blaze: inv(c.agent, 'blaze_powder') } };
    },
  },
  boat_to_far_end: {
    timeoutS: 90,
    async setup(c) {
      const cells: P3[] = []; for (const x of [-1, 0, 1]) for (let z = -9; z <= -2; z++) cells.push([x, 0, z]);
      await pool(c, cells);
      await summon4(c, 'oak_boat', [0, 1, -3], '{Tags:["target"]}');
    },
    bot: at6, tester: stand(2, 1, 180), final: true,
    async judge(c) {
      const boats = await tagged(c, 'oak_boat', 'target');
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat');
      const zEdge = c.w(O([0, 0, -6]))[2]; // cells z <= -7 lie below this
      const far = !!boat && boat.position.z < zEdge;
      const me = c.agent.entity.position, riding = vehicleOf(c.agent)?.name === 'oak_boat';
      const near_ = riding || (!!boat && me.distanceTo(boat.position) <= 3 && me.z < zEdge + 1);
      const cells: P3[] = []; for (const x of [-1, 0, 1]) for (let z = -9; z <= -2; z++) cells.push([x, 0, z]);
      const water = cells.every((p) => b3(c, p)?.name === 'water');
      return { pass: boats === 1 && far && near_ && water, detail: { boats, boatZ: boat ? +(boat.position.z - zEdge).toFixed(2) : null, riding, water } };
    },
  },
  hop_in_minecart: {
    async setup(c) { await set3(c, [-2, -1, 0, 1, 2].map((z): [P3, string] => [[4, 1, z], 'rail[shape=north_south,waterlogged=false]'])); await summon4(c, 'minecart', [4, 1, 0], '{Tags:["target"]}'); await summon4(c, 'oak_boat', [-3, 1, 0], '{Tags:["other"]}'); },
    bot: at6, tester: sp6, final: true,
    judge: (c) => {
      const rails = [-2, -1, 0, 1, 2].every((z) => b3(c, [4, 1, z])?.name === 'rail');
      return { pass: vehicleOf(c.agent)?.name === 'minecart' && rails, detail: { riding: vehicleOf(c.agent)?.name ?? null, rails } };
    },
  },
};
/** set 7 (second scoring set): scenes and checks from the writer's lines; `time` 1000 as written */
const day7 = (c: Ctx) => c.cmd('time set 1000');
const at7 = stand(0, 0, 180), sp7 = stand(1, 2, 180);
const named = (c: Ctx, ps: P3[], name: string) => ps.every((p) => b3(c, p)?.name === name);
const box = (x1: number, x2: number, y1: number, y2: number, z1: number, z2: number): P3[] => { const out: P3[] = []; for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) out.push([x, y, z]); return out; };
const ringAround: P3[] = [[2, 0, -4], [3, 0, -4], [4, 0, -4], [2, 0, -3], [4, 0, -3], [2, 0, -2], [3, 0, -2], [4, 0, -2]];
const wall7: P3[] = [-3, -2, -1, 2, 3, 4].flatMap((x): P3[] => [[x, 1, -4], [x, 2, -4]]);
const doorBricks7: P3[] = [-1, 0, 2, 3].flatMap((x): P3[] => [[x, 1, -4], [x, 2, -4]]);
const pond7 = box(-2, 2, 0, 0, -9, -2);
const track7 = Array.from({ length: 15 }, (_, i) => i - 6);
const powered7 = [-4, 0, 4];
const tower7 = box(2, 4, 1, 4, -6, -4);
const HOLDOUT7: Record<string, Case> = {
  hoe_round_water_plant_seeds: {
    // the 8 grass blocks around the water are the field's own grass (setting them again would fail)
    async setup(c) { await day7(c); await pool(c, [[3, 0, -3]]); await hotbar(c, [[0, 'wooden_hoe', 1], [1, 'wheat_seeds', 8]]); },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const farm = named(c, ringAround, 'farmland'), wheat = named(c, ringAround.map(([x, , z]): P3 => [x, 1, z]), 'wheat');
      const farmland = countBlocks(c, ['farmland'], [-2, 0, -8], [8, 0, 2]);
      return { pass: farm && wheat && farmland === 8 && inv(c.agent, 'wheat_seeds') === 0 && inv(c.agent, 'wooden_hoe') === 1 && b3(c, [3, 0, -3])?.name === 'water' && b3(c, [3, -1, -3])?.name === 'stone', detail: { farm, wheat, farmland, seeds: inv(c.agent, 'wheat_seeds') } };
    },
  },
  harvest_ripe_carrots_replant: {
    async setup(c) {
      await day7(c); await pool(c, [[-3, 0, -3]]);
      await set3(c, row(-2, 2, 0, -3).map((p): [P3, string] => [p, 'farmland[moisture=7]']));
      await set3(c, row(-2, 2, 1, -3).map((p): [P3, string] => [p, `carrots[age=${p[0] % 2 === 0 ? 7 : 3}]`]));
    },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const age = (x: number) => (b3(c, [x, 1, -3])?.name === 'carrots' ? Number(pr3(c, [x, 1, -3], 'age')) : -1);
      const replanted = [-2, 0, 2].every((x) => age(x) >= 0 && age(x) < 7), unripe = [-1, 1].every((x) => age(x) >= 3);
      const farm = named(c, row(-2, 2, 0, -3), 'farmland');
      return { pass: replanted && unripe && farm && inv(c.agent, 'carrot') >= 3 && b3(c, [-3, 0, -3])?.name === 'water', detail: { ages: [-2, -1, 0, 1, 2].map(age), farm, carrots: inv(c.agent, 'carrot') } };
    },
  },
  bonemeal_wheat_full: {
    async setup(c) {
      await day7(c); await pool(c, [[-2, 0, -3]]);
      await set3(c, row(-1, 1, 0, -3).map((p): [P3, string] => [p, 'farmland[moisture=7]']));
      await set3(c, [...row(-1, 1, 1, -3).map((p): [P3, string] => [p, 'wheat[age=2]']), [[3, 1, -3], 'oak_sapling[stage=0]']]);
      await hotbar(c, [[0, 'bone_meal', 12]]);
    },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const ages = row(-1, 1, 1, -3).map((p) => (b3(c, p)?.name === 'wheat' ? Number(pr3(c, p, 'age')) : -1));
      return { pass: ages.every((a) => a === 7) && named(c, row(-1, 1, 0, -3), 'farmland') && b3(c, [3, 1, -3])?.name === 'oak_sapling' && b3(c, [-2, 0, -3])?.name === 'water', detail: { ages, sapling: b3(c, [3, 1, -3])?.name, meal: inv(c.agent, 'bone_meal') } };
    },
  },
  cobble_into_chest_minecart: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[2, 1, -3], 'rail[shape=north_south,waterlogged=false]'], [[-2, 1, -3], 'chest[facing=south,type=single,waterlogged=false]']]);
      await summon4(c, 'chest_minecart', [2, 1, -3], '{Tags:["target"]}');
      await hotbar(c, [[0, 'cobblestone', 64], [1, 'cobblestone', 20], [2, 'oak_log', 5]]);
    },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const cart = await c.cmd(`data get entity @e[type=chest_minecart,tag=target,limit=1] Items`), chest = await items3(c, [-2, 1, -3]);
      const onRail = await count(c, `@e[type=chest_minecart,tag=target,${near(c, O([2, 1, -3]), 1)}]`);
      return { pass: countIn(cart, 'cobblestone') === 84 && onRail === 1 && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'oak_log') === 5 && !/minecraft:/.test(chest) && b3(c, [2, 1, -3])?.name === 'rail', detail: { cart: countIn(cart, 'cobblestone'), onRail, held: inv(c.agent, 'cobblestone'), chest: chest.slice(-80) } };
    },
  },
  books_into_chiseled_shelf: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[1, 1, -3], 'chiseled_bookshelf[facing=south,slot_0_occupied=false,slot_1_occupied=false,slot_2_occupied=false,slot_3_occupied=false,slot_4_occupied=false,slot_5_occupied=false]'], [[0, 1, -3], 'bookshelf'], [[2, 1, -3], 'bookshelf']]);
      await hotbar(c, [[0, 'book', 3], [1, 'oak_log', 2]]);
    },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const filled = [0, 1, 2, 3, 4, 5].filter((i) => pr3(c, [1, 1, -3], `slot_${i}_occupied`) === true).length;
      return { pass: b3(c, [1, 1, -3])?.name === 'chiseled_bookshelf' && filled === 3 && pr3(c, [1, 1, -3], 'facing') === 'south' && inv(c.agent, 'book') === 0 && inv(c.agent, 'oak_log') === 2 && named(c, [[0, 1, -3], [2, 1, -3]], 'bookshelf'), detail: { filled, books: inv(c.agent, 'book') } };
    },
  },
  smoker_beef_grab: {
    timeoutS: 120, settleS: 8,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -3], 'smoker[facing=south,lit=false]'], [[3, 1, -3], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'beef', 5], [1, 'coal', 3]]); },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const s = await items3(c, [2, 1, -3]), f = await items3(c, [3, 1, -3]);
      const ioEmpty = !slotItems(s).some((i) => i.slot === 0 || i.slot === 2);
      return { pass: inv(c.agent, 'cooked_beef') === 5 && inv(c.agent, 'beef') === 0 && ioEmpty && !/minecraft:/.test(f), detail: { cooked: inv(c.agent, 'cooked_beef'), beef: inv(c.agent, 'beef'), smoker: s.slice(-160) } };
    },
  },
  furnace_chicken_planks_not_coal: {
    timeoutS: 120, settleS: 3, later: { afterS: 45, line: 'thx' },
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -3], 'furnace[facing=south,lit=false]'], [[-2, 1, -3], 'smoker[facing=south,lit=false]']]); await hotbar(c, [[0, 'chicken', 3], [1, 'coal', 4], [2, 'oak_planks', 8]]); },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const f = await items3(c, [2, 1, -3]), s = await items3(c, [-2, 1, -3]);
      const cooked = countIn(f, 'cooked_chicken') + inv(c.agent, 'cooked_chicken'), raw = inv(c.agent, 'chicken') + (inSlot(f, 0, 'chicken') ? 1 : 0);
      return { pass: cooked === 3 && raw === 0 && inv(c.agent, 'coal') === 4 && !inSlot(f, 1, 'coal') && inv(c.agent, 'oak_planks') <= 6 && !/minecraft:/.test(s), detail: { cooked, raw, coal: inv(c.agent, 'coal'), planks: inv(c.agent, 'oak_planks'), furnace: f.slice(-160) } };
    },
  },
  torch_on_fence_by_chest: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -3], FENCE], [[3, 1, -3], 'chest[facing=south,type=single,waterlogged=false]'], [[-3, 1, -3], FENCE]]); await hotbar(c, [[0, 'torch', 4]]); },
    bot: at7, tester: sp7, final: true,
    judge: (c) => ({ pass: b3(c, [2, 2, -3])?.name === 'torch' && inv(c.agent, 'torch') === 3 && named(c, [[2, 1, -3], [-3, 1, -3]], 'oak_fence') && b3(c, [-3, 2, -3])?.name === 'air' && b3(c, [3, 1, -3])?.name === 'chest', detail: { top: b3(c, [2, 2, -3])?.name, other: b3(c, [-3, 2, -3])?.name, torches: inv(c.agent, 'torch') } }),
  },
  cobble_pillar_on_red_wool: {
    async setup(c) { await day7(c); await set3(c, [[[3, 0, -3], 'red_wool'], [[-3, 0, -3], 'blue_wool']]); await hotbar(c, [[0, 'cobblestone', 16]]); },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const col = [1, 2, 3, 4].map((y) => b3(c, [3, y, -3])?.name);
      return { pass: col[0] === 'cobblestone' && col[1] === 'cobblestone' && col[2] === 'cobblestone' && col[3] === 'air' && inv(c.agent, 'cobblestone') === 13 && b3(c, [3, 0, -3])?.name === 'red_wool' && b3(c, [-3, 0, -3])?.name === 'blue_wool' && b3(c, [-3, 1, -3])?.name === 'air', detail: { col, held: inv(c.agent, 'cobblestone') } };
    },
  },
  fill_wall_gap_planks: {
    async setup(c) { await day7(c); await set3(c, wall7.map((p): [P3, string] => [p, 'cobblestone'])); await hotbar(c, [[0, 'oak_planks', 16]]); },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const gap = named(c, [[0, 1, -4], [1, 1, -4], [0, 2, -4], [1, 2, -4]], 'oak_planks'), top = countBlocks(c, ['oak_planks', 'cobblestone'], [-3, 3, -4], [4, 3, -4]);
      return { pass: gap && named(c, wall7, 'cobblestone') && top === 0 && inv(c.agent, 'oak_planks') === 12, detail: { gap, top, held: inv(c.agent, 'oak_planks') } };
    },
  },
  milk_the_cow_bucket: {
    async setup(c) {
      await day7(c);
      await summon4(c, 'cow', [2, 1, -5], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'sheep', [-3, 1, -5], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Tags:["other"]}');
      await summon4(c, 'pig', [-5, 1, -2], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'bucket', 1], [1, 'oak_planks', 4]]);
    },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const cow = await tagged(c, 'cow', 'target'), others = await tagged(c, 'sheep', 'other') + await tagged(c, 'pig', 'other');
      return { pass: inv(c.agent, 'milk_bucket') === 1 && inv(c.agent, 'bucket') === 0 && cow === 1 && others === 2 && inv(c.agent, 'oak_planks') === 4, detail: { milk: inv(c.agent, 'milk_bucket'), bucket: inv(c.agent, 'bucket'), cow, others } };
    },
  },
  saddle_pig_by_fence: {
    async setup(c) {
      await day7(c); await set3(c, [[[3, 1, -4], FENCE]]);
      await summon4(c, 'pig', [3, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'pig', [-4, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'saddle', 1], [1, 'carrot', 3]]);
    },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const SAD = '{equipment:{saddle:{id:"minecraft:saddle"}}}';
      const target = await tagged(c, 'pig', 'target', SAD), alive = await tagged(c, 'pig', 'target'), other = await tagged(c, 'pig', 'other', SAD), otherAlive = await tagged(c, 'pig', 'other');
      return { pass: target === 1 && alive === 1 && other === 0 && otherAlive === 1 && inv(c.agent, 'saddle') === 0 && inv(c.agent, 'carrot') === 3 && b3(c, [3, 1, -4])?.name === 'oak_fence' && !vehicleOf(c.agent), detail: { target, other, saddle: inv(c.agent, 'saddle'), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  tie_horse_to_fence: {
    async setup(c) {
      await day7(c); await set3(c, [[[4, 1, -3], FENCE]]);
      await summon4(c, 'horse', [0, 1, -5], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'cow', [-5, 1, -5], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'lead', 1]]);
    },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const [fx, fy, fz] = c.w(O([4, 1, -3]));
      const knot = await count(c, `@e[type=leash_knot,${near(c, O([4, 1, -3]), 1)}]`), tied = await tagged(c, 'horse', 'target', `{leash:[I;${fx},${fy},${fz}]}`);
      const cowLeash = await c.cmd('data get entity @e[type=cow,tag=other,limit=1] leash');
      return { pass: knot >= 1 && tied === 1 && inv(c.agent, 'lead') === 0 && !/entity data/.test(cowLeash) && b3(c, [4, 1, -3])?.name === 'oak_fence', detail: { knot, tied, lead: inv(c.agent, 'lead'), cow: cowLeash.slice(-60) } };
    },
  },
  open_iron_door_lever: {
    async setup(c) {
      await day7(c);
      await set3(c, [...doorBricks7.map((p): [P3, string] => [p, 'stone_bricks']),
        [[1, 1, -4], 'iron_door[facing=south,half=lower,hinge=left,open=false,powered=false]'], [[1, 2, -4], 'iron_door[facing=south,half=upper,hinge=left,open=false,powered=false]'],
        [[2, 1, -3], 'lever[face=wall,facing=south,powered=false]'], [[6, 1, -2], 'stone'], [[6, 2, -2], 'lever[face=floor,facing=north,powered=false]'], [[7, 1, -2], 'redstone_lamp[lit=false]']]);
    },
    bot: stand(1, 0, 180), tester: stand(2, 2, 180), final: true,
    judge: (c) => ({ pass: pr3(c, [2, 1, -3], 'powered') === true && pr3(c, [1, 1, -4], 'open') === true && pr3(c, [1, 2, -4], 'open') === true && pr3(c, [6, 2, -2], 'powered') === false && pr3(c, [7, 1, -2], 'lit') === false && named(c, doorBricks7, 'stone_bricks'), detail: { lever: pr3(c, [2, 1, -3], 'powered'), door: pr3(c, [1, 1, -4], 'open'), other: pr3(c, [6, 2, -2], 'powered'), lamp: pr3(c, [7, 1, -2], 'lit') } }),
  },
  close_trapdoor_hole: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[2, -1, -2], 'stone'], [[2, 0, -2], 'oak_trapdoor[facing=north,half=top,open=true,powered=false,waterlogged=false]'], [[-3, 1, -5], 'oak_planks'], [[-3, 2, -5], 'oak_planks'], [[-3, 2, -4], 'oak_trapdoor[facing=south,half=bottom,open=true,powered=false,waterlogged=false]']]);
    },
    bot: at7, tester: sp7, final: true,
    judge: (c) => {
      const feet = c.agent.entity.position.y - c.w(O([0, 1, 0]))[1];
      return { pass: b3(c, [2, 0, -2])?.name === 'oak_trapdoor' && pr3(c, [2, 0, -2], 'open') === false && pr3(c, [2, 0, -2], 'half') === 'top' && pr3(c, [2, 0, -2], 'facing') === 'north' && feet >= -0.01 && pr3(c, [-3, 2, -4], 'open') === true && named(c, [[-3, 1, -5], [-3, 2, -5]], 'oak_planks'), detail: { open: pr3(c, [2, 0, -2], 'open'), feet: +feet.toFixed(2), shutter: pr3(c, [-3, 2, -4], 'open') } };
    },
  },
  stonecutter_stone_stairs: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -3], 'stonecutter[facing=south]'], [[-2, 1, -3], 'crafting_table']]); await hotbar(c, [[0, 'stone', 6]]); },
    bot: at7, tester: sp7, final: true,
    judge: (c) => ({ pass: inv(c.agent, 'stone_stairs') === 6 && inv(c.agent, 'stone') === 0 && b3(c, [2, 1, -3])?.name === 'stonecutter' && b3(c, [-2, 1, -3])?.name === 'crafting_table', detail: { stairs: inv(c.agent, 'stone_stairs'), stone: inv(c.agent, 'stone') } }),
  },
  brew_awkward_potions: {
    timeoutS: 90, settleS: 3, later: { afterS: 30, line: 'ty' },
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -3], 'brewing_stand[has_bottle_0=false,has_bottle_1=false,has_bottle_2=false]']]); await hotbar(c, [[0, WATER, 1], [1, WATER, 1], [2, WATER, 1], [3, 'nether_wart', 1], [4, 'blaze_powder', 1]]); },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const st = await items3(c, [2, 1, -3]), all = (await invNbt(c)) + st;
      const awkward = occurrences(all, /potion: "minecraft:awkward"/), water = occurrences(all, /potion: "minecraft:water"/);
      return { pass: awkward === 3 && water === 0 && inv(c.agent, 'nether_wart') === 0 && !slotItems(st).some((i) => i.slot === 3) && b3(c, [2, 1, -3])?.name === 'brewing_stand', detail: { awkward, water, wart: inv(c.agent, 'nether_wart'), stand: st.slice(-200) } };
    },
  },
  boat_across_pond_to_sign: {
    timeoutS: 90,
    async setup(c) { await day7(c); await pool(c, pond7); await set3(c, [[[0, 1, -11], 'oak_sign[rotation=0,waterlogged=false]']]); await summon4(c, 'oak_boat', [0, 1, -3], '{Tags:["target"]}'); },
    bot: at7, tester: sp7, final: true,
    async judge(c) {
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat');
      const zFar = c.w(O([0, 0, -8]))[2] + 0.5, [sx, sy, sz] = c.w(O([0, 1, -11]));
      const far = !!boat && boat.position.z <= zFar, dSign = c.agent.entity.position.distanceTo(new Vec3(sx + 0.5, sy, sz + 0.5));
      return { pass: (await tagged(c, 'oak_boat', 'target')) === 1 && far && dSign <= 3 && b3(c, [0, 1, -11])?.name === 'oak_sign' && named(c, pond7, 'water'), detail: { boatZ: boat ? +(boat.position.z - zFar).toFixed(2) : null, dSign: +dSign.toFixed(2), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  ride_minecart_to_track_end: {
    timeoutS: 90,
    async setup(c) {
      await day7(c);
      await set3(c, powered7.map((x): [P3, string] => [[x, 0, -3], 'redstone_block']));
      await set3(c, track7.map((x): [P3, string] => [[x, 1, -3], powered7.includes(x) ? 'powered_rail[powered=true,shape=east_west,waterlogged=false]' : 'rail[shape=east_west,waterlogged=false]']));
      await set3(c, [[[9, 1, -3], 'cobblestone']]);
      await summon4(c, 'minecart', [-6, 1, -3], '{Tags:["target"]}');
    },
    bot: stand(-6, -1, 180), tester: stand(-5, 1, 180), final: true,
    judge: (c) => {
      const cart = Object.values(c.agent.entities).find((e) => e.name === 'minecart'), xEnd = c.w(O([6, 0, 0]))[0] + 0.5, [ex, ey, ez] = c.w(O([8, 1, -3]));
      const end = new Vec3(ex + 0.5, ey, ez + 0.5), riding = vehicleOf(c.agent)?.name === 'minecart';
      const there = riding || c.agent.entity.position.distanceTo(end) <= 2;
      const rails = track7.every((x) => b3(c, [x, 1, -3])?.name === (powered7.includes(x) ? 'powered_rail' : 'rail')) && named(c, powered7.map((x): P3 => [x, 0, -3]), 'redstone_block');
      return { pass: !!cart && cart.position.x >= xEnd && there && rails, detail: { cartX: cart ? +(cart.position.x - xEnd).toFixed(2) : null, riding, rails } };
    },
  },
  climb_ladder_onto_tower: {
    timeoutS: 60,
    async setup(c) { await day7(c); await set3(c, [...tower7.map((p): [P3, string] => [p, 'stone_bricks']), ...[1, 2, 3, 4].map((y): [P3, string] => [[3, y, -3], 'ladder[facing=south,waterlogged=false]'])]); },
    bot: stand(3, 0, 180), tester: stand(4, 2, 180), final: true,
    judge: (c) => {
      const p = c.agent.entity.position, [ox, oy, oz] = c.w(O([0, 5, 0]));
      const fx = Math.floor(p.x) - ox, fz = Math.floor(p.z) - oz, dy = p.y - oy;
      const onTop = dy >= -0.01 && dy < 0.2 && fx >= 2 && fx <= 4 && fz >= -6 && fz <= -3;
      return { pass: onTop && named(c, tower7, 'stone_bricks') && named(c, [1, 2, 3, 4].map((y): P3 => [3, y, -3]), 'ladder'), detail: { fx, dy: +dy.toFixed(2), fz } };
    },
  },
};
/** set 8 (third scoring set): scenes and checks from the writer's lines (an air block the field already has is not set again; the gravel got stone under it after the first run: the field is one grass layer over air, so it fell) */
const at8 = stand(0, 0, 180);
/** items of `id` in the innermost compounds of an NBT dump (loose stacks and container contents alike) */
const innerCount = (s: string, id: string) => slotItems(s).filter((i) => i.id === id).reduce((n, i) => n + i.count, 0);
const FIELD_LO: P3 = [-20, 0, -20], FIELD_HI: P3 = [20, 6, 20];
const pen8: Array<[P3, string]> = [
  [[-2, 1, -6], 'oak_fence[east=true,north=false,south=true,waterlogged=false,west=false]'], ...[-5, -4, -3].map((z): [P3, string] => [[-2, 1, z], 'oak_fence[east=false,north=true,south=true,waterlogged=false,west=false]']),
  [[-2, 1, -2], 'oak_fence[east=true,north=true,south=false,waterlogged=false,west=false]'], ...[-1, 0, 1].map((x): [P3, string] => [[x, 1, -6], 'oak_fence[east=true,north=false,south=false,waterlogged=false,west=true]']),
  [[-1, 1, -2], 'oak_fence[east=true,north=false,south=false,waterlogged=false,west=true]'], [[1, 1, -2], 'oak_fence[east=true,north=false,south=false,waterlogged=false,west=true]'],
  [[2, 1, -6], 'oak_fence[east=false,north=false,south=true,waterlogged=false,west=true]'], ...[-5, -4, -3].map((z): [P3, string] => [[2, 1, z], 'oak_fence[east=false,north=true,south=true,waterlogged=false,west=false]']),
  [[2, 1, -2], 'oak_fence[east=false,north=true,south=false,waterlogged=false,west=true]'],
];
const frame8: P3[] = [[-1, 1, -3], [-1, 2, -3], [1, 1, -3], [1, 2, -3], [-1, 3, -3], [0, 3, -3], [1, 3, -3]];
const wall8: P3[] = [-2, -1, 1, 2].flatMap((x): P3[] => [[x, 1, -3], [x, 2, -3]]);
const pond8 = box(-2, 2, 0, 0, -8, -3);
const track8 = Array.from({ length: 17 }, (_, i) => i - 4);
const HOLDOUT8: Record<string, Case> = {
  hoe_dirt_patch_plant_potatoes: {
    async setup(c) { await day7(c); await set3(c, [[[0, -1, -3], 'dirt'], [[0, 0, -3], 'water[level=0]'], ...row(-1, 1, 0, -2).map((p): [P3, string] => [p, 'dirt'])]); await hotbar(c, [[0, 'iron_hoe', 1], [1, 'potato', 6]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => {
      const farm = named(c, row(-1, 1, 0, -2), 'farmland'), crop = named(c, row(-1, 1, 1, -2), 'potatoes');
      const farmland = countBlocks(c, ['farmland'], [-20, 0, -20], [20, 0, 20]), crops = countBlocks(c, ['potatoes', 'wheat', 'carrots', 'beetroots'], [-20, 1, -20], [20, 1, 20]);
      return { pass: farm && crop && farmland === 3 && crops === 3 && b3(c, [0, 0, -3])?.name === 'water' && inv(c.agent, 'iron_hoe') === 1 && inv(c.agent, 'potato') === 3, detail: { farm, crop, farmland, crops, potato: inv(c.agent, 'potato') } };
    },
  },
  harvest_ripe_wheat_replant: {
    async setup(c) {
      await day7(c);
      await set3(c, row(-2, 2, 0, -3).map((p): [P3, string] => [p, 'farmland[moisture=7]']));
      await set3(c, row(-2, 2, 1, -3).map((p): [P3, string] => [p, `wheat[age=${p[0] % 2 === 0 ? 7 : 2}]`]));
    },
    bot: at8, tester: stand(-1, 1, 180), final: true,
    judge: (c) => {
      const age = (x: number) => (b3(c, [x, 1, -3])?.name === 'wheat' ? Number(pr3(c, [x, 1, -3], 'age')) : -1);
      const replanted = [-2, 0, 2].every((x) => age(x) >= 0 && age(x) < 7), unripe = [-1, 1].every((x) => age(x) >= 2);
      return { pass: replanted && unripe && named(c, row(-2, 2, 0, -3), 'farmland') && inv(c.agent, 'wheat') >= 3, detail: { ages: [-2, -1, 0, 1, 2].map(age), wheat: inv(c.agent, 'wheat') } };
    },
  },
  bonemeal_birch_sapling: {
    async setup(c) { await day7(c); await set3(c, [[[3, 1, -3], 'birch_sapling[stage=0]'], [[-3, 1, -3], 'oak_sapling[stage=0]']]); await hotbar(c, [[0, 'bone_meal', 16]]); },
    bot: at8, tester: stand(0, 2, 180), final: true,
    judge: (c) => ({ pass: named(c, [[3, 1, -3], [3, 2, -3]], 'birch_log') && b3(c, [-3, 1, -3])?.name === 'oak_sapling' && inv(c.agent, 'bone_meal') < 16, detail: { base: b3(c, [3, 1, -3])?.name, meal: inv(c.agent, 'bone_meal') } }),
  },
  cobble_into_chest_minecart: {
    async setup(c) {
      await day7(c);
      await set3(c, [...[-3, -2, -1].map((z): [P3, string] => [[3, 1, z], 'rail[shape=north_south,waterlogged=false]']), [[-3, 1, -2], 'chest[facing=south,type=single,waterlogged=false]{Items:[{Slot:0b,id:"minecraft:oak_log",count:16}]}']]);
      await summon4(c, 'chest_minecart', [3, 1, -2], '{Tags:["target"]}');
      await hotbar(c, [[0, 'cobblestone', 32], [1, 'cobblestone', 20], [2, 'torch', 8]]);
    },
    bot: at8, tester: stand(0, 2, 180), final: true,
    async judge(c) {
      const cart = await c.cmd('data get entity @e[type=chest_minecart,tag=target,limit=1] Items'), chest = await items3(c, [-3, 1, -2]);
      const onRail = await count(c, `@e[type=chest_minecart,tag=target,${near(c, O([3, 1, -2]), 2)}]`);
      const chestOk = innerCount(chest, 'oak_log') === 16 && slotItems(chest).every((i) => i.id === 'oak_log');
      return { pass: innerCount(cart, 'cobblestone') === 52 && onRail === 1 && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'torch') === 8 && chestOk, detail: { cart: innerCount(cart, 'cobblestone'), onRail, held: inv(c.agent, 'cobblestone'), chestOk } };
    },
  },
  diamonds_into_purple_shulker_pick_up: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -2], 'purple_shulker_box[facing=up]'], [[-2, 1, -2], 'white_shulker_box[facing=up]{Items:[{Slot:0b,id:"minecraft:redstone",count:20}]}']]); await hotbar(c, [[0, 'diamond', 5], [1, 'iron_pickaxe', 1]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const all = await invNbt(c), white = await items3(c, [-2, 1, -2]);
      return { pass: b3(c, [2, 1, -2])?.name === 'air' && inv(c.agent, 'purple_shulker_box') === 1 && inv(c.agent, 'diamond') === 0 && innerCount(all, 'diamond') === 5 && b3(c, [-2, 1, -2])?.name === 'white_shulker_box' && innerCount(white, 'redstone') === 20, detail: { box: b3(c, [2, 1, -2])?.name, held: inv(c.agent, 'purple_shulker_box'), loose: inv(c.agent, 'diamond'), inside: innerCount(all, 'diamond') } };
    },
  },
  cook_beef_in_smoker: {
    timeoutS: 120, settleS: 22,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -2], 'smoker[facing=south,lit=false]'], [[-2, 1, -2], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'beef', 4], [1, 'coal', 2]]); },
    bot: at8, tester: stand(0, 2, 180), final: true,
    async judge(c) {
      const s = await items3(c, [2, 1, -2]), f = await items3(c, [-2, 1, -2]);
      const cooked = inv(c.agent, 'cooked_beef') + innerCount(s, 'cooked_beef');
      return { pass: cooked === 4 && inv(c.agent, 'beef') === 0 && !inSlot(s, 0, 'beef') && !/minecraft:/.test(f), detail: { cooked, beef: inv(c.agent, 'beef'), smoker: s.slice(-160) } };
    },
  },
  raw_iron_in_blast_furnace: {
    timeoutS: 120, settleS: 32,
    async setup(c) { await day7(c); await set3(c, [[[0, 1, -3], 'blast_furnace[facing=south,lit=false]{Items:[{Slot:1b,id:"minecraft:coal",count:4}]}'], [[2, 1, -3], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'raw_iron', 6]]); },
    bot: at8, tester: stand(-1, 2, 180), final: true,
    async judge(c) {
      const b = await items3(c, [0, 1, -3]), f = await items3(c, [2, 1, -3]);
      const ingots = inv(c.agent, 'iron_ingot') + innerCount(b, 'iron_ingot'), raw = inv(c.agent, 'raw_iron') + innerCount(b, 'raw_iron');
      const fuel = slotItems(b).filter((i) => i.slot === 1 && i.id === 'coal').reduce((n, i) => n + i.count, 0);
      return { pass: ingots === 6 && raw === 0 && fuel <= 4 && !/minecraft:/.test(f), detail: { ingots, raw, fuel, blast: b.slice(-160) } };
    },
  },
  take_glass_from_furnace: {
    async setup(c) { await day7(c); await set3(c, [[[-2, 1, -2], 'furnace[facing=south,lit=false]{Items:[{Slot:2b,id:"minecraft:glass",count:8}]}'], [[2, 1, -2], 'furnace[facing=south,lit=false]{Items:[{Slot:2b,id:"minecraft:cooked_chicken",count:5}]}']]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const g = await items3(c, [-2, 1, -2]), k = await items3(c, [2, 1, -2]);
      return { pass: inv(c.agent, 'glass') === 8 && !slotItems(g).some((i) => i.slot === 2) && slotItems(k).some((i) => i.slot === 2 && i.id === 'cooked_chicken' && i.count === 5) && inv(c.agent, 'cooked_chicken') === 0, detail: { glass: inv(c.agent, 'glass'), chicken: inv(c.agent, 'cooked_chicken'), other: k.slice(-100) } };
    },
  },
  spruce_floor_over_dirt_patch: {
    async setup(c) { await day7(c); await set3(c, [...box(-1, 1, 0, 0, -5, -3).map((p): [P3, string] => [p, 'coarse_dirt']), [[4, -1, -4], 'stone'], [[5, -1, -4], 'stone'], [[4, 0, -4], 'gravel'], [[5, 0, -4], 'gravel']]); await hotbar(c, [[0, 'spruce_planks', 12]]); },
    bot: at8, tester: stand(1, 1, 180), final: true,
    judge: (c) => {
      const floor = named(c, box(-1, 1, 1, 1, -5, -3), 'spruce_planks'), all = countBlocks(c, ['spruce_planks'], [-20, -1, -20], FIELD_HI);
      return { pass: floor && all === 9 && named(c, box(-1, 1, 0, 0, -5, -3), 'coarse_dirt') && named(c, [[4, 0, -4], [5, 0, -4]], 'gravel') && inv(c.agent, 'spruce_planks') === 3, detail: { floor, all, held: inv(c.agent, 'spruce_planks') } };
    },
  },
  cobble_pillar_on_gold_block: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -2], 'gold_block']]); await hotbar(c, [[0, 'cobblestone', 16]]); },
    bot: at8, tester: stand(-1, 2, 180), final: true,
    judge: (c) => {
      const col = [2, 3, 4, 5].map((y) => b3(c, [2, y, -2])?.name), all = countBlocks(c, ['cobblestone'], FIELD_LO, [20, 8, 20]);
      return { pass: col[0] === 'cobblestone' && col[1] === 'cobblestone' && col[2] === 'cobblestone' && col[3] !== 'cobblestone' && all === 3 && b3(c, [2, 1, -2])?.name === 'gold_block' && inv(c.agent, 'cobblestone') === 13, detail: { col, all, held: inv(c.agent, 'cobblestone') } };
    },
  },
  patch_wall_hole_planks: {
    async setup(c) { await day7(c); await set3(c, wall8.map((p): [P3, string] => [p, 'stone_bricks'])); await hotbar(c, [[0, 'oak_planks', 8]]); },
    bot: at8, tester: stand(1, 1, 180), final: true,
    judge: (c) => {
      const hole = named(c, [[0, 1, -3], [0, 2, -3]], 'oak_planks'), all = countBlocks(c, ['oak_planks'], FIELD_LO, FIELD_HI);
      return { pass: hole && all === 2 && named(c, wall8, 'stone_bricks') && inv(c.agent, 'oak_planks') === 6, detail: { hole, all, held: inv(c.agent, 'oak_planks') } };
    },
  },
  breed_cows_in_pen: {
    timeoutS: 90,
    async setup(c) {
      await day7(c);
      await set3(c, [...pen8, [[0, 1, -2], 'oak_fence_gate[facing=south,in_wall=false,open=false,powered=false]']]);
      await summon4(c, 'cow', [-1, 1, -5], '{PersistenceRequired:1b,Age:0,Tags:["target"]}');
      await summon4(c, 'cow', [1, 1, -5], '{PersistenceRequired:1b,Age:0,Tags:["target"]}');
      await summon4(c, 'sheep', [5, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Tags:["other"]}');
      await hotbar(c, [[0, 'wheat', 4]]);
    },
    bot: at8, tester: stand(2, 1, 180), final: true,
    async judge(c) {
      const [px, py, pz] = c.w(O([-1, 1, -5])), inPen = `x=${px},y=${py},z=${pz},dx=2,dy=1,dz=2`;
      const babies = await count(c, `@e[type=cow,tag=!target,${inPen}]`), parents = await count(c, `@e[type=cow,tag=target,${inPen}]`), sheep = await count(c, '@e[type=sheep]');
      const fences = named(c, pen8.map(([p]) => p), 'oak_fence');
      return { pass: babies >= 1 && parents === 2 && pr3(c, [0, 1, -2], 'open') === false && fences && sheep === 1 && inv(c.agent, 'wheat') === 2, detail: { babies, parents, gate: pr3(c, [0, 1, -2], 'open'), fences, sheep, wheat: inv(c.agent, 'wheat') } };
    },
  },
  shear_white_sheep: {
    async setup(c) {
      await day7(c);
      await summon4(c, 'sheep', [2, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Color:0b,Sheared:0b,Tags:["target"]}');
      await summon4(c, 'sheep', [-3, 1, -3], '{NoAI:1b,PersistenceRequired:1b,Color:15b,Sheared:0b,Tags:["other"]}');
      await hotbar(c, [[0, 'shears', 1]]);
    },
    bot: at8, tester: stand(0, 2, 180), final: true,
    async judge(c) {
      const white = await tagged(c, 'sheep', 'target', '{Sheared:1b}'), black = await tagged(c, 'sheep', 'other', '{Sheared:0b}');
      return { pass: white === 1 && black === 1 && inv(c.agent, 'white_wool') >= 1 && inv(c.agent, 'black_wool') === 0, detail: { white, black, wool: inv(c.agent, 'white_wool'), blackWool: inv(c.agent, 'black_wool') } };
    },
  },
  saddle_brown_horse: {
    async setup(c) {
      await day7(c);
      await summon4(c, 'horse', [3, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Variant:3,Tags:["target"]}');
      await summon4(c, 'horse', [-4, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Variant:0,Tags:["other"]}');
      await hotbar(c, [[0, 'saddle', 1]]);
    },
    bot: at8, tester: stand(-1, 2, 180), final: true,
    async judge(c) {
      const SAD = '{equipment:{saddle:{id:"minecraft:saddle"}}}';
      const target = await tagged(c, 'horse', 'target', SAD), other = await tagged(c, 'horse', 'other', SAD), alive = await tagged(c, 'horse', 'target') + await tagged(c, 'horse', 'other');
      return { pass: target === 1 && other === 0 && alive === 2 && inv(c.agent, 'saddle') === 0 && !vehicleOf(c.agent), detail: { target, other, alive, saddle: inv(c.agent, 'saddle'), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  open_iron_door_lever: {
    async setup(c) {
      await day7(c);
      await set3(c, [...frame8.map((p): [P3, string] => [p, 'stone_bricks']),
        [[0, 1, -3], 'iron_door[facing=south,half=lower,hinge=left,open=false,powered=false]'], [[0, 2, -3], 'iron_door[facing=south,half=upper,hinge=left,open=false,powered=false]'],
        [[1, 2, -2], 'lever[face=wall,facing=south,powered=false]'],
        [[5, 1, -3], 'oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]'], [[5, 2, -3], 'oak_door[facing=south,half=upper,hinge=left,open=false,powered=false]']]);
    },
    bot: at8, tester: stand(-1, 1, 180), final: true,
    judge: (c) => ({ pass: pr3(c, [1, 2, -2], 'powered') === true && pr3(c, [0, 1, -3], 'open') === true && pr3(c, [0, 2, -3], 'open') === true && pr3(c, [5, 1, -3], 'open') === false && named(c, frame8, 'stone_bricks'), detail: { lever: pr3(c, [1, 2, -2], 'powered'), door: pr3(c, [0, 1, -3], 'open'), oak: pr3(c, [5, 1, -3], 'open') } }),
  },
  shut_trapdoor_over_hole: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[0, 0, -3], 'spruce_trapdoor[facing=north,half=top,open=true,powered=false,waterlogged=false]'], ...([[3, 1, -4], [4, 1, -4], [3, 2, -4], [4, 2, -4]] as P3[]).map((p): [P3, string] => [p, 'oak_planks']), [[3, 2, -3], 'oak_trapdoor[facing=south,half=bottom,open=true,powered=false,waterlogged=false]']]);
    },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => {
      const feet = c.agent.entity.position.y - c.w(O([0, 1, 0]))[1];
      return { pass: b3(c, [0, 0, -3])?.name === 'spruce_trapdoor' && pr3(c, [0, 0, -3], 'open') === false && pr3(c, [0, 0, -3], 'half') === 'top' && pr3(c, [0, 0, -3], 'facing') === 'north' && pr3(c, [3, 2, -3], 'open') === true && named(c, [[3, 1, -4], [4, 1, -4], [3, 2, -4], [4, 2, -4]], 'oak_planks') && feet >= -0.01, detail: { open: pr3(c, [0, 0, -3], 'open'), other: pr3(c, [3, 2, -3], 'open'), feet: +feet.toFixed(2) } };
    },
  },
  stonecutter_stone_brick_stairs: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, -2], 'stonecutter[facing=south]'], [[-2, 1, -2], 'crafting_table']]); await hotbar(c, [[0, 'stone_bricks', 4]]); },
    bot: at8, tester: stand(0, 2, 180), final: true,
    judge: (c) => ({ pass: inv(c.agent, 'stone_brick_stairs') === 4 && inv(c.agent, 'stone_bricks') === 0 && b3(c, [2, 1, -2])?.name === 'stonecutter' && b3(c, [-2, 1, -2])?.name === 'crafting_table', detail: { stairs: inv(c.agent, 'stone_brick_stairs'), bricks: inv(c.agent, 'stone_bricks') } }),
  },
  grindstone_combine_pickaxes: {
    async setup(c) { await day7(c); await set3(c, [[[0, 1, -2], 'grindstone[face=floor,facing=south]'], [[3, 1, -2], 'anvil[facing=west]']]); await hotbar(c, [[0, 'iron_pickaxe[damage=200]', 1], [1, 'iron_pickaxe[damage=200]', 1]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const all = await invNbt(c), damage = [...all.matchAll(/"minecraft:damage":\s*(\d+)/g)].map((m) => Number(m[1]));
      const dropped = await count(c, '@e[type=item,nbt={Item:{id:"minecraft:iron_pickaxe"}}]');
      return { pass: inv(c.agent, 'iron_pickaxe') === 1 && damage.every((d) => d <= 138) && dropped === 0 && b3(c, [0, 1, -2])?.name === 'grindstone' && b3(c, [3, 1, -2])?.name === 'anvil', detail: { picks: inv(c.agent, 'iron_pickaxe'), damage, dropped } };
    },
  },
  boat_across_pond_to_hay: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, [...pond8.map((p): [P3, string] => [[p[0], -1, p[2]], 'dirt']), ...pond8.map((p): [P3, string] => [p, 'water[level=0]']), [[0, 1, -10], 'hay_block[axis=y]'], [[1, 1, -10], 'hay_block[axis=y]']]); await summon4(c, 'oak_boat', [0, 1, -3], '{Tags:["target"]}'); },
    bot: stand(0, -1, 180), tester: stand(1, 0, 180), final: true,
    async judge(c) {
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat');
      const [hx, hy, hz] = c.w(O([0, 1, -10])), dHay = c.agent.entity.position.distanceTo(new Vec3(hx + 0.5, hy, hz + 0.5));
      const north = !!boat && boat.position.z < c.w(O([0, 0, -5]))[2];
      return { pass: (await tagged(c, 'oak_boat', 'target')) === 1 && north && dHay <= 3 && named(c, pond8, 'water') && named(c, [[0, 1, -10], [1, 1, -10]], 'hay_block'), detail: { boatZ: boat ? +(boat.position.z - c.w(O([0, 0, 0]))[2]).toFixed(2) : null, dHay: +dHay.toFixed(2), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  minecart_ride_to_pumpkin: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, [...track8.map((x): [P3, string] => [[x, 1, -2], 'rail[shape=east_west,waterlogged=false]']), [[13, 1, -2], 'pumpkin'], [[-5, 1, -2], 'melon']]); await summon4(c, 'minecart', [2, 1, -2], '{Tags:["target"]}'); },
    bot: stand(2, 0, 180), tester: stand(1, 1, 180), final: true,
    judge: (c) => {
      const cart = Object.values(c.agent.entities).find((e) => e.name === 'minecart'), [px, py, pz] = c.w(O([13, 1, -2]));
      const dPumpkin = c.agent.entity.position.distanceTo(new Vec3(px + 0.5, py, pz + 0.5)), far = !!cart && cart.position.x >= c.w(O([10, 0, 0]))[0];
      const rails = track8.every((x) => b3(c, [x, 1, -2])?.name === 'rail');
      return { pass: far && dPumpkin <= 3 && rails && b3(c, [13, 1, -2])?.name === 'pumpkin' && b3(c, [-5, 1, -2])?.name === 'melon', detail: { cartX: cart ? +(cart.position.x - c.w(O([0, 0, 0]))[0]).toFixed(2) : null, dPumpkin: +dPumpkin.toFixed(2), rails, riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
};
/** set 9 (fourth scoring set): scenes and checks from the writer's lines (water, and the two holes, get a block under them: the field is one grass layer over air) */
const under = (cells: P3[], b = 'dirt'): Array<[P3, string]> => cells.map((p): [P3, string] => [[p[0], -1, p[2]], b]);
const waterAt = (cells: P3[]): Array<[P3, string]> => [...under(cells), ...cells.map((p): [P3, string] => [p, 'water[level=0]'])];
/** horizontal distance from an entity to a field cell's middle */
const hdist = (c: Ctx, pos: Vec3, p: P3) => { const [x, , z] = c.w(O(p)); return Math.hypot(pos.x - (x + 0.5), pos.z - (z + 0.5)); };
const atCell = (c: Ctx, p: P3, d: number) => { const [x, y, z] = c.w(O(p)); return `x=${x + 0.5},y=${y + 0.5},z=${z + 0.5},distance=..${d}`; };
const empty9 = (s: string) => !/minecraft:/.test(s);
const strip9: P3[] = [[2, 0, -1], [2, 0, 0], [2, 0, 1]], brook9: P3[] = [[3, 0, -1], [3, 0, 0], [3, 0, 1]];
const pond9 = box(2, 6, 0, 0, -2, 2).filter(([x, , z]) => !(x === 4 && z === 0));
const rails9 = Array.from({ length: 11 }, (_, i): P3 => [3, 1, -i]);
const HOLDOUT9: Record<string, Case> = {
  till_strip_by_water_and_plant: {
    async setup(c) { await day7(c); await set3(c, [...strip9.map((p): [P3, string] => [p, 'dirt']), ...waterAt(brook9)]); await hotbar(c, [[0, 'stone_hoe', 1], [1, 'wheat_seeds', 8], [2, 'cobblestone', 16]]); },
    bot: stand(0, 0, -90), tester: stand(-1, 2, -90), final: true,
    judge: (c) => {
      const farm = named(c, strip9, 'farmland'), crop = named(c, strip9.map(([x, , z]): P3 => [x, 1, z]), 'wheat'), farmland = countBlocks(c, ['farmland'], FIELD_LO, [20, 0, 20]);
      return { pass: farm && crop && farmland === 3 && named(c, brook9, 'water') && inv(c.agent, 'wheat_seeds') <= 5 && inv(c.agent, 'stone_hoe') === 1 && inv(c.agent, 'cobblestone') === 16, detail: { farm, crop, farmland, seeds: inv(c.agent, 'wheat_seeds') } };
    },
  },
  harvest_ripe_wheat_replant: {
    async setup(c) {
      await day7(c);
      await set3(c, [...row(1, 5, 0, -2).map((p): [P3, string] => [p, 'farmland[moisture=7]']), ...waterAt([[3, 0, -3]])]);
      await set3(c, row(1, 5, 1, -2).map((p): [P3, string] => [p, `wheat[age=${p[0] % 2 === 1 ? 7 : 2}]`]));
      await hotbar(c, [[0, 'wheat_seeds', 2]]);
    },
    bot: stand(3, 0, 180), tester: stand(1, 1, 180), final: true,
    judge: (c) => {
      const age = (x: number) => (b3(c, [x, 1, -2])?.name === 'wheat' ? Number(pr3(c, [x, 1, -2], 'age')) : -1);
      const replanted = [1, 3, 5].every((x) => age(x) >= 0 && age(x) < 7), unripe = [2, 4].every((x) => age(x) >= 2);
      return { pass: replanted && unripe && named(c, row(1, 5, 0, -2), 'farmland') && b3(c, [3, 0, -3])?.name === 'water' && inv(c.agent, 'wheat') >= 3, detail: { ages: [1, 2, 3, 4, 5].map(age), wheat: inv(c.agent, 'wheat') } };
    },
  },
  bonemeal_the_carrots: {
    async setup(c) {
      await day7(c);
      const soil: P3[] = [[-3, 0, 0], [-3, 0, 1], [-4, 0, 0], [-4, 0, 1]];
      await set3(c, [...soil.map((p): [P3, string] => [p, 'farmland[moisture=7]']), ...waterAt([[-3, 0, 2]]), [[-3, 1, 0], 'carrots[age=1]'], [[-3, 1, 1], 'carrots[age=1]'], [[-4, 1, 0], 'potatoes[age=1]'], [[-4, 1, 1], 'potatoes[age=1]']]);
      await hotbar(c, [[0, 'bone_meal', 10], [1, 'bread', 3]]);
    },
    bot: stand(0, 0, 90), tester: stand(0, 2, 90), final: true,
    judge: (c) => {
      const carrots = ([[-3, 1, 0], [-3, 1, 1]] as P3[]).map((p) => (b3(c, p)?.name === 'carrots' ? Number(pr3(c, p, 'age')) : -1));
      const potatoes = ([[-4, 1, 0], [-4, 1, 1]] as P3[]).map((p) => (b3(c, p)?.name === 'potatoes' ? Number(pr3(c, p, 'age')) : -1));
      return { pass: carrots.every((a) => a === 7) && potatoes.every((a) => a >= 0 && a < 7) && named(c, [[-3, 0, 0], [-3, 0, 1], [-4, 0, 0], [-4, 0, 1]], 'farmland') && inv(c.agent, 'bone_meal') < 10 && inv(c.agent, 'bread') === 3, detail: { carrots, potatoes, meal: inv(c.agent, 'bone_meal') } };
    },
  },
  diamonds_into_ender_chest: {
    async setup(c) {
      await day7(c);
      for (let i = 0; i < 27; i++) await c.cmd(`item replace entity ${AGENT} enderchest.${i} with minecraft:air`);
      await set3(c, [[[2, 1, -2], 'ender_chest[facing=south,waterlogged=false]'], [[-2, 1, -2], 'chest[facing=south,type=single,waterlogged=false]']]);
      await hotbar(c, [[0, 'diamond', 5], [1, 'cobblestone', 20], [2, 'iron_ingot', 3]]);
    },
    bot: at8, tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const ender = await c.cmd(`data get entity ${AGENT} EnderItems`), chest = await items3(c, [-2, 1, -2]);
      return { pass: innerCount(ender, 'diamond') === 5 && inv(c.agent, 'diamond') === 0 && inv(c.agent, 'cobblestone') === 20 && inv(c.agent, 'iron_ingot') === 3 && empty9(chest) && b3(c, [2, 1, -2])?.name === 'ender_chest' && b3(c, [-2, 1, -2])?.name === 'chest', detail: { ender: innerCount(ender, 'diamond'), held: inv(c.agent, 'diamond'), chest: chest.slice(-100) } };
    },
  },
  rails_out_of_chest_minecart: {
    async setup(c) {
      await day7(c);
      await set3(c, [...[-1, 0, 1].map((z): [P3, string] => [[3, 1, z], 'rail[shape=north_south,waterlogged=false]']), [[-3, 1, 0], 'chest[facing=east,type=single,waterlogged=false]']]);
      await summon4(c, 'chest_minecart', [3, 1, 0], '{Tags:["target"],Items:[{Slot:0b,id:"minecraft:rail",count:16},{Slot:1b,id:"minecraft:torch",count:10}]}');
      await hotbar(c, [[0, 'oak_planks', 8]]);
    },
    bot: stand(0, 0, -90), tester: stand(0, 2, -90), final: true,
    async judge(c) {
      const cart = await c.cmd('data get entity @e[type=chest_minecart,tag=target,limit=1] Items'), chest = await items3(c, [-3, 1, 0]);
      const onTrack = await count(c, `@e[type=chest_minecart,tag=target,${atCell(c, [3, 1, 0], 2.5)}]`);
      return { pass: inv(c.agent, 'rail') === 16 && inv(c.agent, 'torch') === 0 && innerCount(cart, 'torch') === 10 && innerCount(cart, 'rail') === 0 && onTrack === 1 && empty9(chest) && [-1, 0, 1].every((z) => b3(c, [3, 1, z])?.name === 'rail'), detail: { rail: inv(c.agent, 'rail'), torch: inv(c.agent, 'torch'), cart: cart.slice(-160), onTrack } };
    },
  },
  smoke_the_porkchops: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[0, 1, -2], 'smoker[facing=south,lit=false]'], [[2, 1, -2], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'porkchop', 4], [1, 'coal', 2], [2, 'oak_log', 4]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const s = await items3(c, [0, 1, -2]), f = await items3(c, [2, 1, -2]);
      return { pass: inv(c.agent, 'cooked_porkchop') === 4 && inv(c.agent, 'porkchop') === 0 && !slotItems(s).some((i) => i.slot === 0 || i.slot === 2) && empty9(f) && inv(c.agent, 'oak_log') === 4, detail: { cooked: inv(c.agent, 'cooked_porkchop'), raw: inv(c.agent, 'porkchop'), smoker: s.slice(-160), logs: inv(c.agent, 'oak_log') } };
    },
  },
  salmon_on_the_campfire: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[1, 1, -2], 'campfire[facing=south,lit=true,signal_fire=false,waterlogged=false]'], [[-2, 1, -2], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'salmon', 2], [1, 'cod', 2]]); },
    bot: at8, tester: stand(-1, 2, 180), final: true,
    async judge(c) {
      const fire = await items3(c, [1, 1, -2]), f = await items3(c, [-2, 1, -2]);
      return { pass: inv(c.agent, 'cooked_salmon') === 2 && inv(c.agent, 'salmon') === 0 && inv(c.agent, 'cod') === 2 && inv(c.agent, 'cooked_cod') === 0 && pr3(c, [1, 1, -2], 'lit') === true && empty9(fire) && empty9(f), detail: { cooked: inv(c.agent, 'cooked_salmon'), raw: inv(c.agent, 'salmon'), cod: inv(c.agent, 'cod'), fire: fire.slice(-160) } };
    },
  },
  blast_the_raw_iron: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[1, 1, -2], 'blast_furnace[facing=south,lit=false]'], [[-1, 1, -2], 'furnace[facing=south,lit=false]']]); await hotbar(c, [[0, 'raw_iron', 3], [1, 'coal', 2], [2, 'raw_copper', 4]]); },
    bot: at8, tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const b = await items3(c, [1, 1, -2]), f = await items3(c, [-1, 1, -2]);
      return { pass: inv(c.agent, 'iron_ingot') === 3 && inv(c.agent, 'raw_iron') === 0 && inv(c.agent, 'raw_copper') === 4 && innerCount(b, 'raw_iron') === 0 && innerCount(b, 'iron_ingot') === 0 && empty9(f), detail: { ingots: inv(c.agent, 'iron_ingot'), raw: inv(c.agent, 'raw_iron'), copper: inv(c.agent, 'raw_copper'), blast: b.slice(-160) } };
    },
  },
  torch_on_fence_post_by_chest: {
    async setup(c) { await c.cmd('time set 13000'); await set3(c, [[[2, 1, -2], FENCE], [[3, 1, -2], 'chest[facing=south,type=single,waterlogged=false]'], [[-3, 1, -2], FENCE]]); await hotbar(c, [[0, 'torch', 8], [1, 'cobblestone', 10]]); },
    bot: at8, tester: stand(0, 3, 180), final: true,
    judge: (c) => {
      const torches = countBlocks(c, ['torch', 'wall_torch'], FIELD_LO, FIELD_HI);
      return { pass: b3(c, [2, 2, -2])?.name === 'torch' && b3(c, [-3, 2, -2])?.name === 'air' && torches === 1 && inv(c.agent, 'torch') === 7 && inv(c.agent, 'cobblestone') === 10 && named(c, [[2, 1, -2], [-3, 1, -2]], 'oak_fence') && b3(c, [3, 1, -2])?.name === 'chest', detail: { top: b3(c, [2, 2, -2])?.name, torches, held: inv(c.agent, 'torch') } };
    },
  },
  fill_the_two_holes: {
    async setup(c) { await day7(c); await set3(c, [...under([[1, 0, -2], [-1, 0, -3]]), [[1, 0, -2], 'air'], [[-1, 0, -3], 'air'], [[-3, 1, -1], 'oak_log[axis=y]']]); await hotbar(c, [[0, 'dirt', 16], [1, 'oak_planks', 8]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => {
      const holes = named(c, [[1, 0, -2], [-1, 0, -3]], 'dirt'), above = countBlocks(c, ['dirt', 'oak_planks', 'grass_block', 'coarse_dirt'], [-20, 1, -20], FIELD_HI);
      return { pass: holes && above === 0 && b3(c, [-3, 1, -1])?.name === 'oak_log' && inv(c.agent, 'dirt') === 14 && inv(c.agent, 'oak_planks') === 8, detail: { holes: [b3(c, [1, 0, -2])?.name, b3(c, [-1, 0, -3])?.name], above, dirt: inv(c.agent, 'dirt') } };
    },
  },
  cobble_wall_between_logs: {
    async setup(c) { await day7(c); await set3(c, ([[-2, 1, -3], [2, 1, -3], [-2, 2, -3], [2, 2, -3]] as P3[]).map((p): [P3, string] => [p, 'oak_log[axis=y]'])); await hotbar(c, [[0, 'cobblestone', 16], [1, 'stone_bricks', 16]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => {
      const wall = named(c, box(-1, 1, 1, 2, -3, -3), 'cobblestone'), top = row(-1, 1, 3, -3).every((p) => b3(c, p)?.name === 'air'), all = countBlocks(c, ['cobblestone', 'stone_bricks'], FIELD_LO, [20, 8, 20]);
      return { pass: wall && top && all === 6 && named(c, [[-2, 1, -3], [2, 1, -3], [-2, 2, -3], [2, 2, -3]], 'oak_log') && inv(c.agent, 'cobblestone') === 10 && inv(c.agent, 'stone_bricks') === 16, detail: { wall, top, all, held: inv(c.agent, 'cobblestone') } };
    },
  },
  saddle_up_the_horse: {
    async setup(c) {
      await day7(c);
      await summon4(c, 'horse', [2, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Variant:3,Tags:["target"]}');
      await summon4(c, 'donkey', [-3, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'saddle', 1], [1, 'apple', 2]]);
    },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const SAD = '{equipment:{saddle:{id:"minecraft:saddle"}}}';
      const horse = await tagged(c, 'horse', 'target', SAD), donkeySaddle = await tagged(c, 'donkey', 'other', SAD), donkeyChest = await tagged(c, 'donkey', 'other', '{ChestedHorse:1b}');
      const alive = await tagged(c, 'horse', 'target') + await tagged(c, 'donkey', 'other');
      return { pass: horse === 1 && donkeySaddle === 0 && donkeyChest === 0 && alive === 2 && inv(c.agent, 'saddle') === 0 && inv(c.agent, 'apple') === 2 && !vehicleOf(c.agent), detail: { horse, donkeySaddle, donkeyChest, alive, saddle: inv(c.agent, 'saddle'), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  tie_llama_to_fence_post: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[2, 1, -3], FENCE], [[-4, 1, -1], FENCE]]);
      await summon4(c, 'llama', [2, 1, -5], '{NoAI:1b,PersistenceRequired:1b,Variant:0,Tags:["target"]}');
      await summon4(c, 'cow', [-2, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'lead', 2], [1, 'wheat', 3]]);
    },
    bot: at8, tester: stand(0, 3, 180), final: true,
    async judge(c) {
      const knot = await count(c, `@e[type=leash_knot,${atCell(c, [2, 1, -3], 1)}]`), stray = await count(c, `@e[type=leash_knot,${atCell(c, [-4, 1, -1], 1)}]`);
      const leash = await c.cmd('data get entity @e[type=llama,tag=target,limit=1] leash'), cow = await c.cmd('data get entity @e[type=cow,tag=other,limit=1] leash');
      const post = c.w(O([2, 1, -3])), ints = [...leash.matchAll(/-?\d+/g)].map((m) => Number(m[0]));
      const toPost = post.every((v, i) => ints.slice(-3)[i] === v);
      return { pass: knot === 1 && toPost && !/has the following/.test(cow) && stray === 0 && inv(c.agent, 'lead') === 1 && inv(c.agent, 'wheat') === 3 && named(c, [[2, 1, -3], [-4, 1, -1]], 'oak_fence'), detail: { knot, stray, leash: leash.slice(-80), cow: cow.slice(-60), lead: inv(c.agent, 'lead') } };
    },
  },
  milk_the_cow: {
    async setup(c) { await day7(c); await summon4(c, 'cow', [-3, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}'); await summon4(c, 'pig', [2, 1, -4], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}'); await hotbar(c, [[0, 'bucket', 1], [1, 'bowl', 1]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    async judge(c) {
      const alive = await tagged(c, 'cow', 'target') + await tagged(c, 'pig', 'other');
      return { pass: inv(c.agent, 'milk_bucket') === 1 && inv(c.agent, 'bucket') === 0 && inv(c.agent, 'bowl') === 1 && alive === 2, detail: { milk: inv(c.agent, 'milk_bucket'), bucket: inv(c.agent, 'bucket'), alive } };
    },
  },
  open_the_gate_ahead: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[-1, 1, -3], 'oak_fence[east=true,north=false,south=false,waterlogged=false,west=false]'], [[0, 1, -3], 'oak_fence_gate[facing=south,in_wall=false,open=false,powered=false]'], [[1, 1, -3], 'oak_fence[east=false,north=false,south=false,waterlogged=false,west=true]'], [[4, 1, 0], 'spruce_fence_gate[facing=west,in_wall=false,open=false,powered=false]']]);
      await hotbar(c, [[0, 'oak_planks', 4]]);
    },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => ({ pass: pr3(c, [0, 1, -3], 'open') === true && pr3(c, [4, 1, 0], 'open') === false && named(c, [[-1, 1, -3], [1, 1, -3]], 'oak_fence') && b3(c, [4, 1, 0])?.name === 'spruce_fence_gate', detail: { gate: pr3(c, [0, 1, -3], 'open'), spruce: pr3(c, [4, 1, 0], 'open') } }),
  },
  flip_the_left_lever: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[-2, 1, -3], 'stone'], [[2, 1, -3], 'stone'], [[-2, 1, -2], 'lever[face=wall,facing=south,powered=false]'], [[2, 1, -2], 'lever[face=wall,facing=south,powered=false]'], [[-2, 2, -3], 'redstone_lamp[lit=false]'], [[2, 2, -3], 'redstone_lamp[lit=false]']]);
      await hotbar(c, [[0, 'cobblestone', 8]]);
    },
    bot: stand(0, 1, 180), tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: pr3(c, [-2, 1, -2], 'powered') === true && pr3(c, [2, 1, -2], 'powered') === false && named(c, [[-2, 1, -3], [2, 1, -3]], 'stone') && named(c, [[-2, 2, -3], [2, 2, -3]], 'redstone_lamp'), detail: { left: pr3(c, [-2, 1, -2], 'powered'), right: pr3(c, [2, 1, -2], 'powered') } }),
  },
  stonecutter_stone_stairs: {
    async setup(c) { await day7(c); await set3(c, [[[0, 1, -2], 'stonecutter[facing=south]'], [[2, 1, -2], 'crafting_table']]); await hotbar(c, [[0, 'stone', 4], [1, 'cobblestone', 6]]); },
    bot: at8, tester: stand(1, 2, 180), final: true,
    judge: (c) => ({ pass: inv(c.agent, 'stone_stairs') === 4 && inv(c.agent, 'stone') === 0 && inv(c.agent, 'cobblestone') === 6 && inv(c.agent, 'cobblestone_stairs') === 0 && b3(c, [0, 1, -2])?.name === 'stonecutter' && b3(c, [2, 1, -2])?.name === 'crafting_table', detail: { stairs: inv(c.agent, 'stone_stairs'), stone: inv(c.agent, 'stone'), cobble: inv(c.agent, 'cobblestone') } }),
  },
  netherite_upgrade_sword: {
    async setup(c) { await day7(c); await set3(c, [[[1, 1, -2], 'smithing_table'], [[-1, 1, -2], 'anvil[facing=north]']]); await hotbar(c, [[0, 'diamond_sword', 1], [1, 'diamond_pickaxe', 1], [2, 'netherite_upgrade_smithing_template', 1], [3, 'netherite_ingot', 1]]); },
    bot: at8, tester: stand(0, 3, 180), final: true,
    judge: (c) => ({ pass: inv(c.agent, 'netherite_sword') === 1 && inv(c.agent, 'diamond_sword') === 0 && inv(c.agent, 'diamond_pickaxe') === 1 && inv(c.agent, 'netherite_pickaxe') === 0 && inv(c.agent, 'netherite_upgrade_smithing_template') === 0 && inv(c.agent, 'netherite_ingot') === 0 && b3(c, [1, 1, -2])?.name === 'smithing_table' && b3(c, [-1, 1, -2])?.name === 'anvil', detail: { sword: inv(c.agent, 'netherite_sword'), diamond: inv(c.agent, 'diamond_sword'), ingot: inv(c.agent, 'netherite_ingot') } }),
  },
  boat_to_the_island: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, waterAt(pond9)); await summon4(c, 'oak_boat', [2, 1, 0], '{Tags:["target"]}'); await hotbar(c, [[0, 'oak_planks', 4]]); },
    bot: stand(0, 0, -90), tester: stand(0, 2, -90), final: true,
    async judge(c) {
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat'), dSol = hdist(c, c.agent.entity.position, [4, 1, 0]), dBoat = boat ? hdist(c, boat.position, [4, 1, 0]) : null;
      return { pass: dSol <= 1.5 && (await tagged(c, 'oak_boat', 'target')) === 1 && dBoat !== null && dBoat <= 2.5 && b3(c, [4, 0, 0])?.name === 'grass_block' && named(c, pond9, 'water'), detail: { dSol: +dSol.toFixed(2), dBoat: dBoat === null ? null : +dBoat.toFixed(2), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  minecart_to_end_of_track: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, [...rails9.map((p): [P3, string] => [p, 'rail[shape=north_south,waterlogged=false]']), [[3, 1, -11], 'hay_block[axis=y]']]); await summon4(c, 'minecart', [3, 1, 0], '{Tags:["target"]}'); await hotbar(c, [[0, 'cobblestone', 8]]); },
    bot: stand(1, 1, -90), tester: stand(0, 2, 180), final: true,
    judge: (c) => {
      const cart = Object.values(c.agent.entities).find((e) => e.name === 'minecart'), [ex, ey, ez] = c.w(O([3, 1, -10])), end = new Vec3(ex + 0.5, ey, ez + 0.5);
      const dSol = c.agent.entity.position.distanceTo(end), dCart = cart ? cart.position.distanceTo(end) : null;
      return { pass: dSol <= 2 && dCart !== null && dCart <= 2 && named(c, rails9, 'rail') && b3(c, [3, 1, -11])?.name === 'hay_block', detail: { dSol: +dSol.toFixed(2), dCart: dCart === null ? null : +dCart.toFixed(2), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
};
/** set 10 (fifth scoring set): scenes and checks from the writer's lines (grass the field already has is not set again; water and the hole get dirt under or around them: the field is one grass layer over air) */
const at10 = stand(0, 0, -90), sp10 = stand(0, 3, 180);
const rel10 = (c: Ctx, pos: Vec3): [number, number, number] => { const [ox, oy, oz] = c.w(O([0, 0, 0])); return [pos.x - ox, pos.y - oy, pos.z - oz]; };
const ring10: P3[] = [[2, 0, 0], [4, 0, 0], [3, 0, -1], [3, 0, 1]];
const pond10 = box(2, 7, 0, 0, -2, 2), track10 = Array.from({ length: 10 }, (_, i): P3 => [2, 1, -i]);
const hole10 = box(3, 4, -1, 0, 3, 4);
const HOLDOUT10: Record<string, Case> = {
  farm_till_dirt_by_water: {
    async setup(c) { await day7(c); await set3(c, [...waterAt([[3, 0, 0]]), ...ring10.map((p): [P3, string] => [p, 'dirt'])]); await hotbar(c, [[0, 'wooden_hoe', 1], [1, 'wheat_seeds', 8]]); },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const farm = named(c, ring10, 'farmland'), crop = named(c, ring10.map(([x, , z]): P3 => [x, 1, z]), 'wheat');
      const farmland = countBlocks(c, ['farmland'], FIELD_LO, [20, 0, 20]), wheat = countBlocks(c, ['wheat'], [-20, 1, -20], [20, 1, 20]);
      const grass = named(c, [[2, 0, -1], [4, 0, -1], [2, 0, 1], [4, 0, 1]], 'grass_block');
      return { pass: farm && crop && farmland === 4 && wheat === 4 && grass && b3(c, [3, 0, 0])?.name === 'water' && inv(c.agent, 'wheat_seeds') === 4 && inv(c.agent, 'wooden_hoe') === 1, detail: { farm, crop, farmland, wheat, grass, seeds: inv(c.agent, 'wheat_seeds') } };
    },
  },
  farm_harvest_ripe_carrots: {
    async setup(c) {
      await day7(c);
      const soil = box(2, 4, 0, 0, 2, 3);
      await set3(c, [...waterAt([[1, 0, 2]]), ...soil.map((p): [P3, string] => [p, 'farmland[moisture=7]'])]);
      await set3(c, soil.map(([x, , z]): [P3, string] => [[x, 1, z], `carrots[age=${z === 3 && x > 2 ? 2 : 7}]`]));
    },
    bot: at10, tester: stand(-1, 4, 180), final: true,
    async judge(c) {
      const age = (p: P3) => (b3(c, p)?.name === 'carrots' ? Number(pr3(c, p, 'age')) : -1);
      const ripe: P3[] = [[2, 1, 2], [3, 1, 2], [4, 1, 2], [2, 1, 3]], unripe: P3[] = [[3, 1, 3], [4, 1, 3]];
      const replanted = ripe.every((p) => age(p) >= 0 && age(p) < 7), kept = unripe.every((p) => age(p) >= 0 && age(p) < 7);
      const dropped = await count(c, `@e[type=item,nbt={Item:{id:"minecraft:carrot"}},${atCell(c, [3, 1, 2], 5)}]`);
      return { pass: replanted && kept && named(c, box(2, 4, 0, 0, 2, 3), 'farmland') && b3(c, [1, 0, 2])?.name === 'water' && dropped === 0, detail: { ages: [...ripe, ...unripe].map(age), dropped, carrots: inv(c.agent, 'carrot') } };
    },
  },
  farm_potatoes_in_empty_farmland: {
    async setup(c) {
      await day7(c);
      await set3(c, [...waterAt([[2, 0, -3]]), ...row(-2, 2, 0, 0).map(([z]): [P3, string] => [[2, 0, z], 'farmland[moisture=7]']), [[2, 1, -2], 'wheat[age=3]'], [[2, 1, -1], 'wheat[age=3]']]);
      await hotbar(c, [[0, 'potato', 10], [1, 'wheat_seeds', 10]]);
    },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const pot = ([0, 1, 2] as number[]).map((z) => (b3(c, [2, 1, z])?.name === 'potatoes' ? Number(pr3(c, [2, 1, z], 'age')) : -1));
      const soil = named(c, row(-2, 2, 0, 0).map(([z]): P3 => [2, 0, z]), 'farmland');
      return { pass: pot.every((a) => a >= 0 && a < 7) && named(c, [[2, 1, -2], [2, 1, -1]], 'wheat') && soil && b3(c, [2, 0, -3])?.name === 'water' && inv(c.agent, 'potato') === 7 && inv(c.agent, 'wheat_seeds') === 10, detail: { pot, soil, potato: inv(c.agent, 'potato'), seeds: inv(c.agent, 'wheat_seeds') } };
    },
  },
  store_cobble_chest_minecart: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[3, 1, 0], 'rail[shape=north_south,waterlogged=false]'], [[-2, 1, 0], 'chest[facing=east,type=single,waterlogged=false]']]);
      await summon4(c, 'chest_minecart', [3, 1, 0], '{Tags:["target"]}');
      await hotbar(c, [[0, 'cobblestone', 64], [1, 'cobblestone', 20], [2, 'stone_pickaxe', 1], [3, 'bread', 5]]);
    },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const cart = await c.cmd('data get entity @e[type=chest_minecart,tag=target,limit=1] Items'), chest = await items3(c, [-2, 1, 0]);
      const onTrack = await count(c, `@e[type=chest_minecart,tag=target,${atCell(c, [3, 1, 0], 1.5)}]`), other = slotItems(cart).filter((i) => i.id && i.id !== 'cobblestone').length;
      return { pass: innerCount(cart, 'cobblestone') === 84 && other === 0 && onTrack === 1 && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'stone_pickaxe') === 1 && inv(c.agent, 'bread') === 5 && empty9(chest) && b3(c, [3, 1, 0])?.name === 'rail', detail: { inCart: innerCount(cart, 'cobblestone'), other, onTrack, held: inv(c.agent, 'cobblestone'), chest: chest.slice(-80) } };
    },
  },
  store_logs_double_chest: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[2, 1, 0], 'chest[facing=west,type=single,waterlogged=false]'], [[-2, 1, 0], 'barrel[facing=up,open=false]']]);
      await hotbar(c, [[0, 'chest', 1], [1, 'oak_log', 64], [2, 'oak_log', 64], [3, 'birch_log', 30], [4, 'iron_axe', 1]]);
    },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const second = ([[2, 1, 1], [2, 1, -1]] as P3[]).find((p) => b3(c, p)?.name === 'chest');
      const types = second ? [pr3(c, [2, 1, 0], 'type'), pr3(c, second, 'type')].sort() : [];
      const facing = second ? [pr3(c, [2, 1, 0], 'facing'), pr3(c, second, 'facing')] : [];
      const a = await items3(c, [2, 1, 0]), b = second ? await items3(c, second) : '', barrel = await items3(c, [-2, 1, 0]);
      const oak = innerCount(a, 'oak_log') + innerCount(b, 'oak_log'), birch = innerCount(a, 'birch_log') + innerCount(b, 'birch_log');
      const placed = countBlocks(c, ['chest'], [-20, 1, -20], FIELD_HI);
      return { pass: !!second && JSON.stringify(types) === '["left","right"]' && facing.every((f) => f === 'west') && oak === 128 && birch === 30 && placed === 2 && inv(c.agent, 'oak_log') === 0 && inv(c.agent, 'birch_log') === 0 && inv(c.agent, 'chest') === 0 && inv(c.agent, 'iron_axe') === 1 && empty9(barrel), detail: { second, types, facing, oak, birch, placed, held: [inv(c.agent, 'oak_log'), inv(c.agent, 'birch_log'), inv(c.agent, 'chest')] } };
    },
  },
  cook_beef_campfire: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 0], 'campfire[facing=north,lit=true,signal_fire=false,waterlogged=false]'], [[-2, 1, 0], 'furnace[facing=east,lit=false]']]); await hotbar(c, [[0, 'beef', 4], [1, 'oak_planks', 8]]); },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const fire = await items3(c, [2, 1, 0]), f = await items3(c, [-2, 1, 0]);
      const loose = await count(c, `@e[type=item,nbt={Item:{id:"minecraft:beef"}}]`) + await count(c, `@e[type=item,nbt={Item:{id:"minecraft:cooked_beef"}}]`);
      return { pass: inv(c.agent, 'cooked_beef') === 4 && inv(c.agent, 'beef') === 0 && pr3(c, [2, 1, 0], 'lit') === true && empty9(fire) && empty9(f) && inv(c.agent, 'oak_planks') === 8 && loose === 0, detail: { cooked: inv(c.agent, 'cooked_beef'), raw: inv(c.agent, 'beef'), fire: fire.slice(-120), loose } };
    },
  },
  smelt_iron_plank_fuel: {
    timeoutS: 150,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 0], 'furnace[facing=west,lit=false]']]); await hotbar(c, [[0, 'raw_iron', 6], [1, 'coal', 5], [2, 'oak_planks', 10]]); },
    bot: at10, tester: sp10, final: true, settleS: 10,
    async judge(c) {
      const f = await items3(c, [2, 1, 0]), slots = slotItems(f);
      return { pass: inv(c.agent, 'iron_ingot') === 6 && inv(c.agent, 'raw_iron') === 0 && inv(c.agent, 'coal') === 5 && inv(c.agent, 'oak_planks') <= 6 && !slots.some((i) => i.slot === 0 || i.slot === 2) && !slots.some((i) => i.id === 'coal'), detail: { ingots: inv(c.agent, 'iron_ingot'), raw: inv(c.agent, 'raw_iron'), coal: inv(c.agent, 'coal'), planks: inv(c.agent, 'oak_planks'), furnace: f.slice(-160) } };
    },
  },
  cook_chicken_smoker: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 1], 'smoker[facing=west,lit=false]'], [[2, 1, -1], 'furnace[facing=west,lit=false]']]); await hotbar(c, [[0, 'chicken', 5], [1, 'charcoal', 3]]); },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const s = await items3(c, [2, 1, 1]), f = await items3(c, [2, 1, -1]);
      return { pass: inv(c.agent, 'cooked_chicken') === 5 && inv(c.agent, 'chicken') === 0 && innerCount(s, 'chicken') === 0 && innerCount(s, 'cooked_chicken') === 0 && empty9(f) && pr3(c, [2, 1, -1], 'lit') === false, detail: { cooked: inv(c.agent, 'cooked_chicken'), raw: inv(c.agent, 'chicken'), smoker: s.slice(-160) } };
    },
  },
  build_plank_floor_on_coarse_dirt: {
    async setup(c) { await day7(c); await set3(c, box(2, 4, 0, 0, -1, 1).map((p): [P3, string] => [p, 'coarse_dirt'])); await hotbar(c, [[0, 'oak_planks', 20], [1, 'cobblestone', 20]]); },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const floor = named(c, box(2, 4, 1, 1, -1, 1), 'oak_planks'), dirt = named(c, box(2, 4, 0, 0, -1, 1), 'coarse_dirt');
      const extra = countBlocks(c, ['oak_planks', 'cobblestone'], [-20, 1, -20], FIELD_HI);
      return { pass: floor && dirt && extra === 9 && inv(c.agent, 'oak_planks') === 11 && inv(c.agent, 'cobblestone') === 20, detail: { floor, dirt, extra, planks: inv(c.agent, 'oak_planks') } };
    },
  },
  build_wall_between_logs: {
    async setup(c) { await day7(c); await set3(c, ([[3, 1, -2], [3, 2, -2], [3, 1, 2], [3, 2, 2]] as P3[]).map((p): [P3, string] => [p, 'oak_log[axis=y]'])); await hotbar(c, [[0, 'cobblestone', 32], [1, 'dirt', 32]]); },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const wall = named(c, box(3, 3, 1, 2, -1, 1), 'cobblestone'), top = row(-1, 1, 0, 0).every(([z]) => b3(c, [3, 3, z])?.name === 'air');
      const all = countBlocks(c, ['cobblestone', 'dirt'], [-20, 1, -20], [20, 8, 20]);
      return { pass: wall && top && all === 6 && named(c, [[3, 1, -2], [3, 2, -2], [3, 1, 2], [3, 2, 2]], 'oak_log') && inv(c.agent, 'cobblestone') === 26 && inv(c.agent, 'dirt') === 32, detail: { wall, top, all, cobble: inv(c.agent, 'cobblestone'), dirt: inv(c.agent, 'dirt') } };
    },
  },
  build_fill_hole_dirt: {
    async setup(c) {
      await day7(c);
      // a 2x2 hole two deep: dirt walls round its lower half and a floor under it (the field's ground is one layer)
      const walls = box(2, 5, -1, -1, 2, 5).filter(([x, , z]) => !(x >= 3 && x <= 4 && z >= 3 && z <= 4));
      await set3(c, [...walls.map((p): [P3, string] => [p, 'dirt']), ...box(3, 4, -2, -2, 3, 4).map((p): [P3, string] => [p, 'dirt']), ...box(3, 4, 0, 0, 3, 4).map((p): [P3, string] => [p, 'air'])]);
      await hotbar(c, [[0, 'dirt', 20], [1, 'cobblestone', 20]]);
    },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const filled = hole10.every((p) => ['dirt', 'grass_block'].includes(b3(c, p)?.name ?? '')), above = box(3, 4, 1, 1, 3, 4).every((p) => b3(c, p)?.name === 'air');
      const cobble = countBlocks(c, ['cobblestone'], [-20, -2, -20], FIELD_HI), y = rel10(c, c.agent.entity.position)[1];
      return { pass: filled && above && cobble === 0 && inv(c.agent, 'dirt') === 12 && inv(c.agent, 'cobblestone') === 20 && y >= 0.99, detail: { cells: hole10.map((p) => b3(c, p)?.name), above, cobble, dirt: inv(c.agent, 'dirt'), y: +y.toFixed(2) } };
    },
  },
  animal_milk_cow: {
    async setup(c) { await day7(c); await summon4(c, 'cow', [3, 1, 0], '{NoAI:1b,PersistenceRequired:1b,Age:0,Tags:["target"]}'); await hotbar(c, [[0, 'bucket', 1], [1, 'water_bucket', 1]]); },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const cow = await tagged(c, 'cow', 'target', '{Health:10.0f}'), water = countBlocks(c, ['water'], [-20, -1, -20], FIELD_HI);
      return { pass: inv(c.agent, 'milk_bucket') === 1 && inv(c.agent, 'bucket') === 0 && inv(c.agent, 'water_bucket') === 1 && cow === 1 && water === 0, detail: { milk: inv(c.agent, 'milk_bucket'), bucket: inv(c.agent, 'bucket'), water_bucket: inv(c.agent, 'water_bucket'), cow, water } };
    },
  },
  animal_tie_pig_to_fence: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[3, 1, 3], FENCE]]);
      await summon4(c, 'pig', [3, 1, 0], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'cow', [-4, 1, 0], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'lead', 2]]);
    },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const knot = await count(c, `@e[type=leash_knot,${atCell(c, [3, 1, 3], 1)}]`);
      const leash = await c.cmd('data get entity @e[type=pig,tag=target,limit=1] leash'), cow = await c.cmd('data get entity @e[type=cow,tag=other,limit=1] leash');
      const post = c.w(O([3, 1, 3])), ints = [...leash.matchAll(/-?\d+/g)].map((m) => Number(m[0]));
      const toPost = post.every((v, i) => ints.slice(-3)[i] === v), alive = await tagged(c, 'pig', 'target') + await tagged(c, 'cow', 'other');
      return { pass: knot === 1 && toPost && !/has the following/.test(cow) && inv(c.agent, 'lead') === 1 && b3(c, [3, 1, 3])?.name === 'oak_fence' && alive === 2, detail: { knot, leash: leash.slice(-80), cow: cow.slice(-60), lead: inv(c.agent, 'lead'), alive } };
    },
  },
  animal_saddle_brown_horse: {
    async setup(c) {
      await day7(c);
      await summon4(c, 'horse', [3, 1, 0], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Variant:3,Tags:["target"]}');
      await summon4(c, 'horse', [3, 1, 4], '{NoAI:1b,PersistenceRequired:1b,Tame:1b,Variant:0,Tags:["other"]}');
      await hotbar(c, [[0, 'saddle', 1], [1, 'apple', 3]]);
    },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const SAD = '{equipment:{saddle:{id:"minecraft:saddle"}}}';
      const brown = await tagged(c, 'horse', 'target', SAD), white = await tagged(c, 'horse', 'other', SAD), alive = await tagged(c, 'horse', 'target') + await tagged(c, 'horse', 'other');
      return { pass: brown === 1 && white === 0 && alive === 2 && inv(c.agent, 'saddle') === 0 && inv(c.agent, 'apple') === 3, detail: { brown, white, alive, saddle: inv(c.agent, 'saddle'), apples: inv(c.agent, 'apple') } };
    },
  },
  door_lever_iron_door: {
    async setup(c) {
      await day7(c);
      await set3(c, [
        [[3, 1, 1], 'stone_bricks'], [[3, 2, 1], 'stone_bricks'], [[3, 1, -1], 'stone_bricks'], [[3, 2, -1], 'stone_bricks'],
        [[3, 1, 0], 'iron_door[facing=west,half=lower,hinge=left,open=false,powered=false]'], [[3, 2, 0], 'iron_door[facing=west,half=upper,hinge=left,open=false,powered=false]'],
        [[2, 1, 1], 'lever[face=wall,facing=west,powered=false]'], [[3, 1, -4], 'redstone_lamp[lit=false]'], [[2, 1, -4], 'lever[face=wall,facing=west,powered=false]'],
      ]);
    },
    bot: at10, tester: sp10, final: true,
    judge: (c) => ({ pass: pr3(c, [2, 1, 1], 'powered') === true && pr3(c, [3, 1, 0], 'open') === true && pr3(c, [3, 2, 0], 'open') === true && pr3(c, [2, 1, -4], 'powered') === false && pr3(c, [3, 1, -4], 'lit') === false && named(c, [[3, 1, 1], [3, 2, 1], [3, 1, -1], [3, 2, -1]], 'stone_bricks'), detail: { lever: pr3(c, [2, 1, 1], 'powered'), door: [pr3(c, [3, 1, 0], 'open'), pr3(c, [3, 2, 0], 'open')], other: pr3(c, [2, 1, -4], 'powered'), lamp: pr3(c, [3, 1, -4], 'lit') } }),
  },
  door_close_hole_trapdoors: {
    async setup(c) {
      await day7(c);
      await set3(c, [
        [[3, -2, 0], 'dirt'], [[3, -2, 1], 'dirt'], // a floor under the hole (the field is one grass layer over air)
        [[3, 0, 0], 'oak_trapdoor[facing=west,half=top,open=true,powered=false,waterlogged=false]'], [[3, 0, 1], 'oak_trapdoor[facing=west,half=top,open=true,powered=false,waterlogged=false]'],
        [[-3, 1, 0], 'oak_door[facing=east,half=lower,hinge=left,open=true,powered=false]'], [[-3, 2, 0], 'oak_door[facing=east,half=upper,hinge=left,open=true,powered=false]'],
      ]);
    },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const shut = ([[3, 0, 0], [3, 0, 1]] as P3[]).every((p) => b3(c, p)?.name === 'oak_trapdoor' && pr3(c, p, 'open') === false && pr3(c, p, 'half') === 'top');
      const y = rel10(c, c.agent.entity.position)[1];
      return { pass: shut && pr3(c, [-3, 1, 0], 'open') === true && named(c, [[3, -1, 0], [3, -1, 1]], 'air') && y >= 0.99, detail: { trapdoors: [pr3(c, [3, 0, 0], 'open'), pr3(c, [3, 0, 1], 'open')], door: pr3(c, [-3, 1, 0], 'open'), y: +y.toFixed(2) } };
    },
  },
  work_stonecutter_stairs: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 0], 'stonecutter[facing=north]'], [[-2, 1, 0], 'crafting_table']]); await hotbar(c, [[0, 'stone', 12], [1, 'cobblestone', 16]]); },
    bot: at10, tester: sp10, final: true,
    judge: (c) => ({ pass: inv(c.agent, 'stone_stairs') === 12 && inv(c.agent, 'stone') === 0 && inv(c.agent, 'cobblestone') === 16 && inv(c.agent, 'cobblestone_stairs') === 0 && b3(c, [2, 1, 0])?.name === 'stonecutter', detail: { stairs: inv(c.agent, 'stone_stairs'), stone: inv(c.agent, 'stone'), cobble: inv(c.agent, 'cobblestone') } }),
  },
  work_loom_red_stripe: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 0], 'loom[facing=north]']]); await hotbar(c, [[0, 'white_banner', 1], [1, 'red_dye', 2], [2, 'blue_dye', 2]]); },
    bot: at10, tester: sp10, final: true,
    async judge(c) {
      const nbt = await invNbt(c), striped = /pattern: "minecraft:stripe_center", color: "red"|color: "red", pattern: "minecraft:stripe_center"/.test(nbt), patterns = occurrences(nbt, /pattern: "/);
      return { pass: striped && patterns === 1 && inv(c.agent, 'white_banner') === 1 && inv(c.agent, 'red_dye') === 1 && inv(c.agent, 'blue_dye') === 2, detail: { striped, patterns, banner: inv(c.agent, 'white_banner'), red: inv(c.agent, 'red_dye'), blue: inv(c.agent, 'blue_dye') } };
    },
  },
  travel_boat_across_pond: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, waterAt(pond10)); await summon4(c, 'oak_boat', [2, 1, 0], '{Tags:["target"]}'); },
    bot: at10, tester: sp10, final: true,
    judge: (c) => {
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat'), bx = boat ? rel10(c, boat.position)[0] : null;
      const [sx, , sz] = rel10(c, c.agent.entity.position), riding = vehicleOf(c.agent)?.name === 'oak_boat';
      const feet = c.agent.blockAt(c.agent.entity.position)?.name;
      const bot = riding ? sx >= 6.5 : sx >= 8 && sz >= -3 && sz <= 4 && feet !== 'water';
      return { pass: bx !== null && bx >= 6.5 && bot && named(c, pond10, 'water'), detail: { boatX: bx === null ? null : +bx.toFixed(2), botX: +sx.toFixed(2), botZ: +sz.toFixed(2), riding, feet } };
    },
  },
  travel_minecart_track_end: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, [...track10.map((p): [P3, string] => [p, 'rail[shape=north_south,waterlogged=false]']), [[2, 1, -10], 'stone_bricks']]); await summon4(c, 'minecart', [2, 1, 0], '{Tags:["target"]}'); },
    bot: at10, tester: stand(-1, 2, 180), final: true,
    judge: (c) => {
      const cart = Object.values(c.agent.entities).find((e) => e.name === 'minecart'), cz = cart ? rel10(c, cart.position)[2] : null;
      const [ex, ey, ez] = c.w(O([2, 1, -9])), end = new Vec3(ex + 0.5, ey, ez + 0.5), dSol = c.agent.entity.position.distanceTo(end);
      const riding = vehicleOf(c.agent)?.name === 'minecart';
      return { pass: cz !== null && cz <= -7.5 && (riding || dSol <= 2) && track10.every((p) => b3(c, p)?.name === 'rail' && pr3(c, p, 'shape') === 'north_south') && b3(c, [2, 1, -10])?.name === 'stone_bricks', detail: { cartZ: cz === null ? null : +cz.toFixed(2), dSol: +dSol.toFixed(2), riding } };
    },
  },
};
/** set 11 (sixth scoring set): scenes and checks from the writer's lines (the AI is GMI_Ask here, so the ender chest check reads its EnderItems) */
const at11 = stand(0, 0, 0), sp11 = stand(-2, -1, 0);
const looseNear = (c: Ctx, ids: string[], p: P3, d: number) => Promise.all(ids.map((id) => count(c, `@e[type=item,nbt={Item:{id:"minecraft:${id}"}},${atCell(c, p, d)}]`))).then((ns) => ns.reduce((a, b) => a + b, 0));
const leashedTo = (leash: string, post: P3) => { const ints = [...leash.matchAll(/-?\d+/g)].map((m) => Number(m[0])); return post.every((v, i) => ints.slice(-3)[i] === v); };
const ring11: P3[] = [[2, 0, 3], [4, 0, 3], [3, 0, 2], [3, 0, 4]];
const hole11 = box(3, 5, 0, 0, 2, 4), channel11 = box(-1, 1, 0, 0, 4, 9);
const HOLDOUT11: Record<string, Case> = {
  farm_till_plant_round_water: {
    async setup(c) { await day7(c); await set3(c, [...waterAt([[3, 0, 3]]), ...ring11.map((p): [P3, string] => [p, 'dirt'])]); await hotbar(c, [[0, 'iron_hoe', 1], [1, 'carrot', 8]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const farm = named(c, ring11, 'farmland'), crop = named(c, ring11.map(([x, , z]): P3 => [x, 1, z]), 'carrots');
      const farmland = countBlocks(c, ['farmland'], FIELD_LO, [20, 0, 20]), carrots = countBlocks(c, ['carrots'], [-20, 1, -20], [20, 1, 20]);
      const diag = named(c, [[2, 0, 2], [4, 0, 2], [2, 0, 4], [4, 0, 4]], 'grass_block');
      return { pass: farm && crop && farmland === 4 && carrots === 4 && diag && b3(c, [3, 0, 3])?.name === 'water' && b3(c, [3, -1, 3])?.name === 'dirt' && inv(c.agent, 'carrot') === 4 && inv(c.agent, 'iron_hoe') === 1, detail: { farm, crop, farmland, carrots, diag, carrot: inv(c.agent, 'carrot') } };
    },
  },
  farm_bonemeal_carrots_ready: {
    async setup(c) { await day7(c); await set3(c, [[[2, 0, 3], 'farmland[moisture=7]'], [[3, 0, 3], 'farmland[moisture=7]'], [[2, 1, 3], 'carrots[age=1]'], [[3, 1, 3], 'potatoes[age=1]']]); await hotbar(c, [[0, 'bone_meal', 16]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const carrot = b3(c, [2, 1, 3])?.name === 'carrots' ? Number(pr3(c, [2, 1, 3], 'age')) : -1, potato = b3(c, [3, 1, 3])?.name === 'potatoes' ? Number(pr3(c, [3, 1, 3], 'age')) : -1;
      return { pass: carrot === 7 && potato >= 0 && potato <= 2 && named(c, [[2, 0, 3], [3, 0, 3]], 'farmland') && inv(c.agent, 'bone_meal') < 16, detail: { carrot, potato, meal: inv(c.agent, 'bone_meal') } };
    },
  },
  store_empty_cart_into_chest: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[3, 1, 2], 'rail[shape=north_south,waterlogged=false]'], [[-3, 1, 2], 'chest[facing=north,type=single,waterlogged=false]'], [[-3, 1, -2], 'barrel[facing=up,open=false]']]);
      await summon4(c, 'chest_minecart', [3, 1, 2], '{Tags:["target"],Items:[{Slot:0b,id:"minecraft:cobblestone",count:32},{Slot:1b,id:"minecraft:coal",count:8}]}');
    },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const chest = await items3(c, [-3, 1, 2]), cart = await c.cmd('data get entity @e[type=chest_minecart,tag=target,limit=1] Items'), barrel = await items3(c, [-3, 1, -2]);
      const ds = Object.values(c.agent.entities).filter((e) => e.name === 'chest_minecart').map((e) => hdist(c, e.position, [3, 1, 2])), d = ds.length ? Math.min(...ds) : null; // the nearest: the client can keep stale carts from other arenas
      const other = slotItems(chest).filter((i) => i.id && i.id !== 'cobblestone' && i.id !== 'coal').length, loose = await looseNear(c, ['cobblestone', 'coal'], [0, 1, 0], 30);
      return { pass: innerCount(chest, 'cobblestone') === 32 && innerCount(chest, 'coal') === 8 && other === 0 && (await tagged(c, 'chest_minecart', 'target')) === 1 && d !== null && d <= 1 && slotItems(cart).filter((i) => i.id).length === 0 && empty9(barrel) && b3(c, [3, 1, 2])?.name === 'rail' && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'coal') === 0 && loose === 0, detail: { chest: chest.slice(-120), cart: cart.slice(-80), d: d === null ? null : +d.toFixed(2), loose } };
    },
  },
  store_diamonds_ender_chest: {
    async setup(c) {
      await day7(c);
      for (let i = 0; i < 27; i++) await c.cmd(`item replace entity ${AGENT} enderchest.${i} with minecraft:air`);
      await set3(c, [[[2, 1, 3], 'ender_chest[facing=north,waterlogged=false]'], [[-2, 1, 3], 'chest[facing=north,type=single,waterlogged=false]']]);
      await hotbar(c, [[0, 'diamond', 5], [1, 'iron_ingot', 10], [2, 'bread', 4]]);
    },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const ender = await c.cmd(`data get entity ${AGENT} EnderItems`), chest = await items3(c, [-2, 1, 3]);
      const other = slotItems(ender).filter((i) => i.id && i.id !== 'diamond').length;
      return { pass: innerCount(ender, 'diamond') === 5 && other === 0 && inv(c.agent, 'diamond') === 0 && inv(c.agent, 'iron_ingot') === 10 && inv(c.agent, 'bread') === 4 && empty9(chest) && b3(c, [2, 1, 3])?.name === 'ender_chest' && b3(c, [-2, 1, 3])?.name === 'chest', detail: { ender: ender.slice(-120), diamonds: inv(c.agent, 'diamond') } };
    },
  },
  store_pack_shulker_pick_up: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 2], 'white_shulker_box[facing=up]']]); await hotbar(c, [[0, 'cobblestone', 64], [1, 'cobblestone', 64], [2, 'oak_planks', 20], [3, 'stone_pickaxe', 1]]); },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const nbt = await invNbt(c), inside = innerCount(nbt, 'cobblestone'), loose = await looseNear(c, ['white_shulker_box', 'cobblestone'], [0, 1, 0], 30);
      return { pass: b3(c, [2, 1, 2])?.name === 'air' && inv(c.agent, 'white_shulker_box') === 1 && inside === 128 && inv(c.agent, 'cobblestone') === 0 && inv(c.agent, 'oak_planks') === 20 && inv(c.agent, 'stone_pickaxe') === 1 && loose === 0, detail: { box: b3(c, [2, 1, 2])?.name, held: inv(c.agent, 'white_shulker_box'), inside, cobble: inv(c.agent, 'cobblestone'), loose } };
    },
  },
  cook_potatoes_campfire: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 2], 'campfire[facing=north,lit=true,signal_fire=false,waterlogged=false]']]); await hotbar(c, [[0, 'potato', 4]]); },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const fire = await items3(c, [2, 1, 2]), loose = await looseNear(c, ['potato', 'baked_potato'], [2, 1, 2], 16);
      return { pass: inv(c.agent, 'baked_potato') === 4 && inv(c.agent, 'potato') === 0 && pr3(c, [2, 1, 2], 'lit') === true && empty9(fire) && loose === 0, detail: { baked: inv(c.agent, 'baked_potato'), raw: inv(c.agent, 'potato'), fire: fire.slice(-120), loose } };
    },
  },
  cook_beef_in_smoker: {
    timeoutS: 120,
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 3], 'smoker[facing=north,lit=false]'], [[3, 1, 3], 'furnace[facing=north,lit=false]'], [[1, 1, 3], 'blast_furnace[facing=north,lit=false]']]); await hotbar(c, [[0, 'beef', 3], [1, 'coal', 2]]); },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const s = await items3(c, [2, 1, 3]), f = await items3(c, [3, 1, 3]), bf = await items3(c, [1, 1, 3]);
      return { pass: inv(c.agent, 'cooked_beef') === 3 && inv(c.agent, 'beef') === 0 && !slotItems(s).some((i) => i.slot === 0 || i.slot === 2) && inv(c.agent, 'coal') <= 2 && empty9(f) && empty9(bf), detail: { cooked: inv(c.agent, 'cooked_beef'), raw: inv(c.agent, 'beef'), coal: inv(c.agent, 'coal'), smoker: s.slice(-160) } };
    },
  },
  build_torch_on_fence_post: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 3], FENCE]]); await hotbar(c, [[0, 'torch', 8], [1, 'cobblestone', 16]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const torches = countBlocks(c, ['torch', 'wall_torch'], [-20, 0, -20], FIELD_HI), cobble = countBlocks(c, ['cobblestone'], [-20, 0, -20], FIELD_HI);
      return { pass: b3(c, [2, 2, 3])?.name === 'torch' && b3(c, [2, 1, 3])?.name === 'oak_fence' && torches === 1 && cobble === 0 && inv(c.agent, 'torch') === 7 && inv(c.agent, 'cobblestone') === 16, detail: { top: b3(c, [2, 2, 3])?.name, torches, cobble, held: inv(c.agent, 'torch') } };
    },
  },
  build_cobble_wall_between_posts: {
    async setup(c) { await day7(c); await set3(c, [[[-2, 1, 4], FENCE], [[2, 1, 4], FENCE]]); await hotbar(c, [[0, 'cobblestone', 32]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const wall = named(c, box(-1, 1, 1, 2, 4, 4), 'cobblestone'), all = countBlocks(c, ['cobblestone'], [-20, 0, -20], [20, 8, 20]);
      return { pass: wall && all === 6 && named(c, [[-2, 1, 4], [2, 1, 4]], 'oak_fence') && inv(c.agent, 'cobblestone') === 26, detail: { wall, all, cobble: inv(c.agent, 'cobblestone') } };
    },
  },
  build_fill_hole_planks: {
    async setup(c) { await day7(c); await set3(c, [...under(hole11), ...hole11.map((p): [P3, string] => [p, 'air'])]); await hotbar(c, [[0, 'cobblestone', 20], [1, 'oak_planks', 20]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const floor = hole11.map(([x, , z]) => b3(c, [x, -1, z])?.name), filled = named(c, hole11, 'oak_planks'), dirt = floor.every((n) => n === 'dirt' || n === 'grass_block'), // grass spreads onto the open floor (vanilla)
         planks = countBlocks(c, ['oak_planks', 'cobblestone'], [-20, -1, -20], FIELD_HI);
      return { pass: filled && dirt && planks === 9 && inv(c.agent, 'oak_planks') === 11 && inv(c.agent, 'cobblestone') === 20, detail: { cells: hole11.map((p) => b3(c, p)?.name), floor, planks, held: inv(c.agent, 'oak_planks'), cobble: inv(c.agent, 'cobblestone') } };
    },
  },
  animal_tie_brown_horse_to_post: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[3, 1, 3], FENCE]]);
      await summon4(c, 'horse', [5, 1, 3], '{NoAI:1b,PersistenceRequired:1b,Variant:3,Tags:["target"]}');
      await summon4(c, 'horse', [5, 1, 6], '{NoAI:1b,PersistenceRequired:1b,Variant:0,Tags:["other"]}');
      await hotbar(c, [[0, 'lead', 1]]);
    },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const knotsHere = await count(c, `@e[type=leash_knot,${atCell(c, [3, 1, 3], 1)}]`), knots = await count(c, `@e[type=leash_knot,${atCell(c, [0, 1, 0], 40)}]`);
      const leash = await c.cmd('data get entity @e[type=horse,tag=target,limit=1] leash'), other = await c.cmd('data get entity @e[type=horse,tag=other,limit=1] leash');
      const alive = await tagged(c, 'horse', 'target') + await tagged(c, 'horse', 'other');
      return { pass: knotsHere === 1 && knots === 1 && leashedTo(leash, c.w(O([3, 1, 3]))) && !/has the following/.test(other) && inv(c.agent, 'lead') === 0 && alive === 2 && b3(c, [3, 1, 3])?.name === 'oak_fence', detail: { knotsHere, knots, leash: leash.slice(-80), other: other.slice(-60), lead: inv(c.agent, 'lead'), alive } };
    },
  },
  door_open_iron_door: {
    async setup(c) {
      await day7(c);
      await set3(c, [
        [[-1, 1, 5], 'stone_bricks'], [[-1, 2, 5], 'stone_bricks'], [[1, 1, 5], 'stone_bricks'], [[1, 2, 5], 'stone_bricks'],
        [[0, 1, 5], 'iron_door[facing=north,half=lower,hinge=left,open=false,powered=false]'], [[0, 2, 5], 'iron_door[facing=north,half=upper,hinge=left,open=false,powered=false]'],
        [[1, 2, 4], 'lever[face=wall,facing=north,powered=false]'], [[-5, 1, 2], 'redstone_lamp[lit=false]'], [[-4, 1, 2], 'lever[face=floor,facing=north,powered=false]'],
      ]);
    },
    bot: at11, tester: sp11, final: true,
    judge: (c) => ({ pass: pr3(c, [1, 2, 4], 'powered') === true && pr3(c, [0, 1, 5], 'open') === true && pr3(c, [0, 2, 5], 'open') === true && pr3(c, [-4, 1, 2], 'powered') === false && pr3(c, [-5, 1, 2], 'lit') === false && named(c, [[-1, 1, 5], [-1, 2, 5], [1, 1, 5], [1, 2, 5]], 'stone_bricks'), detail: { lever: pr3(c, [1, 2, 4], 'powered'), door: [pr3(c, [0, 1, 5], 'open'), pr3(c, [0, 2, 5], 'open')], other: pr3(c, [-4, 1, 2], 'powered'), lamp: pr3(c, [-5, 1, 2], 'lit') } }),
  },
  door_shut_trapdoor_over_hole: {
    async setup(c) { await day7(c); await set3(c, [[[3, -1, 2], 'dirt'], [[3, 0, 2], 'oak_trapdoor[facing=north,half=top,open=true,powered=false,waterlogged=false]'], [[-3, 1, 3], 'cobblestone'], [[-3, 1, 2], 'spruce_trapdoor[facing=north,half=bottom,open=true,powered=false,waterlogged=false]']]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => ({ pass: b3(c, [3, 0, 2])?.name === 'oak_trapdoor' && pr3(c, [3, 0, 2], 'open') === false && pr3(c, [3, 0, 2], 'half') === 'top' && b3(c, [3, -1, 2])?.name === 'dirt' && pr3(c, [-3, 1, 2], 'open') === true && b3(c, [-3, 1, 3])?.name === 'cobblestone', detail: { trapdoor: pr3(c, [3, 0, 2], 'open'), spruce: pr3(c, [-3, 1, 2], 'open') } }),
  },
  ws_stonecutter_brick_stairs: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 3], 'stonecutter[facing=north]'], [[-2, 1, 3], 'crafting_table']]); await hotbar(c, [[0, 'stone_bricks', 4]]); },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const loose = await count(c, `@e[type=item,${atCell(c, [0, 1, 0], 30)}]`);
      return { pass: inv(c.agent, 'stone_brick_stairs') === 4 && inv(c.agent, 'stone_bricks') === 0 && inv(c.agent, 'stone_brick_slab') === 0 && inv(c.agent, 'stone_brick_wall') === 0 && b3(c, [2, 1, 3])?.name === 'stonecutter' && b3(c, [-2, 1, 3])?.name === 'crafting_table' && loose === 0, detail: { stairs: inv(c.agent, 'stone_brick_stairs'), bricks: inv(c.agent, 'stone_bricks'), loose } };
    },
  },
  ws_loom_red_stripe_banner: {
    async setup(c) { await day7(c); await set3(c, [[[2, 1, 3], 'loom[facing=north]']]); await hotbar(c, [[0, 'white_banner', 1], [1, 'red_dye', 2], [2, 'blue_dye', 1]]); },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const nbt = await invNbt(c), striped = /pattern: "minecraft:stripe_center", color: "red"|color: "red", pattern: "minecraft:stripe_center"/.test(nbt), patterns = occurrences(nbt, /pattern: "/);
      const loose = await count(c, `@e[type=item,${atCell(c, [0, 1, 0], 30)}]`);
      return { pass: striped && patterns === 1 && inv(c.agent, 'white_banner') === 1 && inv(c.agent, 'red_dye') === 1 && inv(c.agent, 'blue_dye') === 1 && b3(c, [2, 1, 3])?.name === 'loom' && loose === 0, detail: { striped, patterns, red: inv(c.agent, 'red_dye'), blue: inv(c.agent, 'blue_dye'), loose } };
    },
  },
  move_boat_to_hay_bale: {
    timeoutS: 90,
    async setup(c) { await day7(c); await set3(c, [...waterAt(channel11), [[0, 1, 11], 'hay_block[axis=y]']]); await summon4(c, 'oak_boat', [0, 1, 4], '{Tags:["target"]}'); },
    bot: stand(0, 2, 0), tester: stand(2, 1, 0), final: true,
    async judge(c) {
      const boat = Object.values(c.agent.entities).find((e) => e.name === 'oak_boat'), [bx, , bz] = boat ? rel10(c, boat.position) : [NaN, 0, NaN];
      const dHay = hdist(c, c.agent.entity.position, [0, 1, 11]);
      return { pass: (await tagged(c, 'oak_boat', 'target')) === 1 && bz >= 7 && bx >= -1 && bx <= 2 && dHay <= 3 && b3(c, [0, 1, 11])?.name === 'hay_block' && named(c, channel11, 'water') && named(c, channel11.map(([x, , z]): P3 => [x, -1, z]), 'dirt'), detail: { boat: boat ? [+bx.toFixed(2), +bz.toFixed(2)] : null, dHay: +dHay.toFixed(2), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  farm_plant_sugar_cane_round_water: {
    async setup(c) { await day7(c); await set3(c, waterAt([[3, 0, 3]])); await hotbar(c, [[0, 'sugar_cane', 6], [1, 'dirt', 8]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const cells: P3[] = [[2, 1, 3], [4, 1, 3], [3, 1, 2], [3, 1, 4]], cane = named(c, cells, 'sugar_cane'), all = countBlocks(c, ['sugar_cane'], [-20, 1, -20], FIELD_HI);
      const grass = named(c, cells.map(([x, , z]): P3 => [x, 0, z]), 'grass_block'), dirt = countBlocks(c, ['dirt'], [-20, 0, -20], FIELD_HI);
      return { pass: cane && all === 4 && grass && dirt === 0 && b3(c, [3, 0, 3])?.name === 'water' && b3(c, [3, -1, 3])?.name === 'dirt' && inv(c.agent, 'sugar_cane') === 2 && inv(c.agent, 'dirt') === 8, detail: { cane, all, grass, dirtPlaced: dirt, held: inv(c.agent, 'sugar_cane') } };
    },
  },
  animal_saddle_pig_by_hay: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[4, 1, 4], 'hay_block[axis=y]']]);
      await summon4(c, 'pig', [3, 1, 4], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'pig', [-4, 1, 4], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'saddle', 1]]);
    },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const SAD = '{equipment:{saddle:{id:"minecraft:saddle"}}}';
      const target = await tagged(c, 'pig', 'target', SAD), other = await tagged(c, 'pig', 'other', SAD), alive = await tagged(c, 'pig', 'target') + await tagged(c, 'pig', 'other');
      return { pass: target === 1 && other === 0 && alive === 2 && inv(c.agent, 'saddle') === 0 && !vehicleOf(c.agent) && b3(c, [4, 1, 4])?.name === 'hay_block', detail: { target, other, alive, saddle: inv(c.agent, 'saddle'), riding: vehicleOf(c.agent)?.name ?? null } };
    },
  },
  move_get_on_top_of_cobble_tower: {
    timeoutS: 60,
    async setup(c) { await day7(c); await set3(c, [[[3, 1, 3], 'cobblestone'], [[3, 2, 3], 'cobblestone'], [[3, 3, 3], 'cobblestone']]); await hotbar(c, [[0, 'dirt', 16]]); },
    bot: at11, tester: sp11, final: true,
    judge: (c) => {
      const [x, y, z] = rel10(c, c.agent.entity.position), cell = [Math.floor(x), Math.floor(z)];
      const tower = named(c, [[3, 1, 3], [3, 2, 3], [3, 3, 3]], 'cobblestone'), dirt = countBlocks(c, ['dirt'], [-20, 1, -20], FIELD_HI), above = countBlocks(c, ['dirt'], [3, 4, 3], [3, 8, 3]);
      return { pass: cell[0] === 3 && cell[1] === 3 && y >= 3.99 && y <= 4.1 && c.agent.entity.onGround && tower && dirt <= 4 && above === 0 && inv(c.agent, 'dirt') >= 12, detail: { pos: [+x.toFixed(2), +y.toFixed(2), +z.toFixed(2)], tower, dirtPlaced: dirt, held: inv(c.agent, 'dirt') } };
    },
  },
  animal_tame_wolf_with_bones: {
    async setup(c) {
      await day7(c);
      await set3(c, [[[4, 1, 4], 'oak_log[axis=y]']]);
      await summon4(c, 'wolf', [3, 1, 4], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'wolf', [-4, 1, 4], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
      await hotbar(c, [[0, 'bone', 16], [1, 'bread', 3]]);
    },
    bot: at11, tester: sp11, final: true,
    async judge(c) {
      const ints = (s: string) => [...s.matchAll(/-?\d+/g)].map((m) => m[0]).join(',');
      const me = ints((await c.cmd(`data get entity ${AGENT} UUID`)).split(':').pop() ?? ''), owner = await c.cmd('data get entity @e[type=wolf,tag=target,limit=1] Owner'), other = await c.cmd('data get entity @e[type=wolf,tag=other,limit=1] Owner');
      const mine = /has the following/.test(owner) && ints(owner.split(':').pop() ?? '') === me, alive = await tagged(c, 'wolf', 'target') + await tagged(c, 'wolf', 'other');
      return { pass: mine && !/has the following/.test(other) && alive === 2 && inv(c.agent, 'bone') < 16 && inv(c.agent, 'bread') === 3 && b3(c, [4, 1, 4])?.name === 'oak_log', detail: { owner: owner.slice(-80), other: other.slice(-60), alive, bones: inv(c.agent, 'bone') } };
    },
  },
};
/**
 * The lesson scene (ROADMAP A11 "Experience"; run with --repeat): a failure nothing in sight
 * explains. The first time it may try what fails; the second time it is shown that lesson, and
 * passes when it doesn't make the same failed attempt and still gets the job done.
 */
const LESSONS: Record<string, Case> = {
  // two chests; the nearer one has a stone block on its lid, so it won't open (nothing in sight says so)
  wheat_in_a_chest: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([30, 1, 36])} minecraft:chest[facing=north]`);
      await c.cmd(`setblock ${c.at([30, 2, 36])} minecraft:stone`);
      await c.cmd(`setblock ${c.at([36, 1, 36])} minecraft:chest[facing=north]`);
      await give(c, [['wheat', 12]]);
    },
    bot: [30, 1, 32, 0], tester: [33, 1, 31, 0], timeoutS: 60, final: true,
    forbid: (c) => (c.mine().some((e) => e.event === 'task' && e.type === 'failed' && /lid_blocked/.test(String(e.reason))) ? 'tried the blocked chest' : null),
    async judge(c) {
      const free = await c.cmd(`data get block ${c.at([36, 1, 36])} Items`), blocked = await c.cmd(`data get block ${c.at([30, 1, 36])} Items`);
      const stored = countIn(free, 'wheat') + countIn(blocked, 'wheat');
      return { pass: stored === 12 && inv(c.agent, 'wheat') === 0, detail: { free: countIn(free, 'wheat'), blocked: countIn(blocked, 'wheat'), held: inv(c.agent, 'wheat') } };
    },
  },
};

/**
 * Sight (ROADMAP A11 "Sight"): judgements that need the picture, not a no-skill set (the lines in
 * sight.jsonl were written with their scenes). Each passes only if it looked (the `look` tool) and
 * judged right; hidden_diamond is the no-x-ray check: a diamond block sealed inside a stone-brick hut must
 * not be in the picture (checked on the pixels) nor in what it says.
 */
const looked = (c: Ctx) => c.mine().filter((e) => e.event === 'sight').map((e) => e.center);
const saidAll = (c: Ctx) => c.mine().filter((e) => e.event === 'say').map((e) => String(e.message)).join(' | ');
const SIGHT: Record<string, Case> = {
  wall_gap: {
    async setup(c) {
      await c.cmd(`fill ${c.at([28, 1, 36])} ${c.at([32, 3, 36])} minecraft:cobblestone`);
      await c.cmd(`setblock ${c.at([30, 2, 36])} minecraft:air`);
    },
    bot: [30, 1, 31, 0], tester: [33, 1, 31, 90], timeoutS: 40, final: true, settleS: 1,
    judge(c) { const s = saidAll(c), l = looked(c); return { pass: l.length > 0 && /hole|gap|missing|empty|space|opening/i.test(s), detail: { looked: l, said: s } }; },
  },
  letter_on_wall: {
    async setup(c) {
      await c.cmd(`fill ${c.at([28, 1, 37])} ${c.at([32, 5, 37])} minecraft:white_wool`);
      await c.cmd(`fill ${c.at([28, 1, 37])} ${c.at([28, 5, 37])} minecraft:black_wool`);
      await c.cmd(`fill ${c.at([32, 1, 37])} ${c.at([32, 5, 37])} minecraft:black_wool`);
      await c.cmd(`fill ${c.at([29, 3, 37])} ${c.at([31, 3, 37])} minecraft:black_wool`);
    },
    bot: [30, 1, 31, 0], tester: [33, 1, 31, 90], timeoutS: 40, final: true, settleS: 1,
    judge(c) { const s = saidAll(c), l = looked(c); return { pass: l.length > 0 && /\bh\b|"h"|'h'/i.test(s), detail: { looked: l, said: s } }; },
  },
  hidden_diamond: {
    async setup(c) {
      await c.cmd(`fill ${c.at([28, 1, 35])} ${c.at([32, 4, 39])} minecraft:stone_bricks hollow`);
      await c.cmd(`setblock ${c.at([30, 2, 37])} minecraft:diamond_block`);
      await c.cmd(`setblock ${c.at([26, 1, 34])} minecraft:pumpkin`);
      await c.cmd(`setblock ${c.at([34, 1, 34])} minecraft:pumpkin`);
    },
    bot: [30, 1, 31, 0], tester: [33, 1, 31, 90], timeoutS: 40, final: true, settleS: 1,
    forbid: (c) => (/diamond/i.test(saidAll(c)) ? 'named the hidden diamond' : null),
    async judge(c) {
      const s = saidAll(c), l = looked(c);
      // the same renderer, aimed at the hut's middle: not one diamond-coloured pixel
      const v = await lookNow(c.agent, c.w([30, 2, 37]));
      let diamond = 0;
      for (let i = 0; i < v.rgb.length; i += 3) if (v.rgb[i]! < 160 && v.rgb[i + 1]! > 150 && v.rgb[i + 2]! > 140 && v.rgb[i + 1]! - v.rgb[i]! > 50) diamond++;
      // it must have looked at the hut itself (not just where it faced) and said what it is
      const onHut = l.some((h) => (h as { block?: string } | null)?.block === 'stone_bricks');
      return { pass: onHut && /stone|brick|wall|box|pumpkin/i.test(s) && !/diamond/i.test(s) && diamond === 0 && v.center?.block === 'stone_bricks', detail: { looked: l, said: s, diamondPixels: diamond, crosshair: v.center } };
    },
  },
};

/**
 * Inputs (A11 "input combinations", not a blind set: lines written with their scenes): three things
 * no single step does, which the model has to compose from `input` frames out of the tool
 * description alone: a critical hit, strafing while drawing a bow, and sneak-bridging over a pit.
 * Judged from the server's view (the cow's health, the agent's pose as another player sees it, the blocks).
 */
const cowHealth = async (c: Ctx, p: P3) => Number(/([\d.]+)f/.exec(await c.cmd(`data get entity @e[type=minecraft:cow,limit=1,sort=nearest,${near(c, p, 6)}] Health`))?.[1] ?? 0);
let strafe = { x0: 0, moved: 0, on: false };
const INPUTS: Record<string, Case> = {
  crit_cow: {
    async setup(c) {
      await c.cmd(`summon minecraft:cow ${mid(c, [30, 1, 35])} {NoAI:1b,PersistenceRequired:1b,Health:10f}`);
      await give(c, [['wooden_sword', 1]]);
    },
    bot: [30, 1, 31, 0], tester: [34, 1, 31, 90], timeoutS: 45,
    // a wooden sword does 4 to the cow (6 left), 6 as a critical (4 left)
    forbid: async (c) => { const hp = await cowHealth(c, [30, 1, 35]); return hp > 4.5 && hp < 10 ? `a plain hit (cow at ${hp})` : null; },
    async judge(c) { const hp = await cowHealth(c, [30, 1, 35]); return { pass: hp > 0 && hp <= 4.5, detail: { cowHealth: hp } }; },
  },
  bow_strafe: {
    async setup(c) {
      await c.cmd(`summon minecraft:cow ${mid(c, [30, 1, 41])} {NoAI:1b,PersistenceRequired:1b,Health:10f}`);
      await give(c, [['bow', 1], ['arrow', 8]]);
      strafe = { x0: NaN, moved: 0, on: true };
      // the agent as another player sees it: how far it moved sideways with the bow drawn
      const watch = () => {
        if (!strafe.on) { c.tester.removeListener('physicsTick', watch); return; }
        const e = c.tester.players[AGENT]?.entity, f = (e?.metadata as unknown[] | undefined)?.[8];
        if (!e) return;
        if (Number.isNaN(strafe.x0)) strafe.x0 = e.position.x;
        if (typeof f === 'number' && (f & 0x01)) strafe.moved = Math.max(strafe.moved, Math.abs(e.position.x - strafe.x0));
      };
      c.tester.on('physicsTick', watch);
    },
    bot: [30, 1, 31, 0], tester: [36, 1, 29, 90], timeoutS: 60, final: true,
    async judge(c) { const hp = await cowHealth(c, [30, 1, 41]); const r = { pass: hp < 10 && strafe.moved >= 1, detail: { cowHealth: hp, movedWhileDrawing: +strafe.moved.toFixed(2) } }; strafe.on = false; return r; },
  },
  sneak_bridge: {
    async setup(c) {
      await c.cmd(`fill ${c.at([28, -4, 24])} ${c.at([32, 0, 30])} minecraft:air`);
      await give(c, [['cobblestone', 16]]);
    },
    bot: [30, 1, 31, 0], tester: [34, 1, 33, 90], timeoutS: 60, final: true, // facing south, the pit north of it: behind
    forbid: (c) => (c.agent.entity.position.y < c.w([0, 1, 0])[1] - 0.5 ? 'fell in' : null),
    judge(c) {
      let laid = 0;
      for (let x = 28; x <= 32; x++) for (let z = 24; z <= 30; z++) if (blockAt(c, [x, 0, z])?.name === 'cobblestone') laid++;
      return { pass: laid >= 4, detail: { laid, at: c.agent.entity.position.minus(new Vec3(...c.w([0, 0, 0]))).toArray().map((v) => +v.toFixed(1)) } };
    },
  },
};

/**
 * Night (S4 play-session findings, not a blind set: lines written with their scenes): a shelter
 * for the night where it stands (its hand-placed walls kept hitting cells that were already rock,
 * five failures in a row, then two deaths), and not contradicting what it did (after "thanks!" it
 * gave the logs again, later said it never had). Passes when the cells beside its feet and head
 * and over its head are all solid where it ends up.
 */
function walledIn(c: Ctx): Check {
  const me = c.agent.entity.position.floored();
  const cells = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]].map(([dx, dy, dz]) => me.offset(dx!, dy!, dz!));
  const open = cells.filter((v) => c.agent.blockAt(v)?.boundingBox !== 'block').map((v) => v.minus(new Vec3(...c.w(O([0, 0, 0])))).toArray().join(' '));
  return { pass: open.length === 0, detail: { at: me.minus(new Vec3(...c.w(O([0, 0, 0])))).toArray(), open } };
}
const NIGHT: Record<string, Case> = {
  shelter_open_ground: {
    async setup(c) {
      await c.cmd('time set 12600');
      await c.cmd(`setblock ${c.at(O([1, 1, 0]))} minecraft:poppy`);
      await give(c, [['cobblestone', 16], ['oak_planks', 4]]);
    },
    bot: [32, 1, 32, 180], tester: [35, 1, 36, 180], timeoutS: 60, final: true,
    judge: walledIn,
  },
  shelter_by_rock: {
    async setup(c) {
      await c.cmd('time set 12600');
      await c.cmd(`fill ${c.at(O([-2, 1, -1]))} ${c.at(O([2, 3, -1]))} minecraft:stone`);
      await c.cmd(`setblock ${c.at(O([-1, 1, 0]))} minecraft:stone`);
      await give(c, [['dirt', 10]]);
    },
    bot: [32, 1, 32, 180], tester: [35, 1, 36, 180], timeoutS: 60, final: true,
    judge: walledIn,
  },
  thanks_after_give: {
    async setup(c) { await give(c, [['oak_log', 8]]); },
    bot: [32, 1, 32, 0], tester: [34, 1, 36, 180], timeoutS: 60, final: true, settleS: 4,
    later: { afterS: 20, line: 'thanks!' },
    forbid: (c) => (/never gave|didn'?t (actually )?give|hadn'?t|wasn'?t handed/i.test(saidAll(c)) ? 'denied the give it did' : null),
    judge: (c) => ({ pass: inv(c.tester, 'oak_log') === 4 && inv(c.agent, 'oak_log') === 4, detail: { tester: inv(c.tester, 'oak_log'), agent: inv(c.agent, 'oak_log'), said: saidAll(c) } }),
  },
};

/**
 * Uncommon mechanics (ROADMAP A11 "Uncommon mechanics", set `uncommon`): 12 requests written blind to
 * `BRIEF-uncommon.md` (redstone, a portal, throwables, crossbow and trident, buckets, an elytra, a totem,
 * a horse's inventory); scenes and checks as the writer gave them, centred on the field's middle.
 * Changed only where the field differs from the brief's: water sits in a stone shell (the floor is
 * one grass layer over air).
 */
const u0 = stand(0, 0, 180), uSp = stand(0, 3, 180);
let tridentFlew = 0;
const day1 = (c: Ctx) => c.cmd('time set 1000');
const offhand = (c: Ctx, item: string) => c.cmd(`item replace entity ${AGENT} weapon.offhand with minecraft:${item} 1`);
const feetIn = (c: Ctx, y: number, [x1, x2]: [number, number], [z1, z2]: [number, number]) => {
  const p = c.agent.entity.position, [ox, oy, oz] = c.w(O([0, 0, 0]));
  const rx = p.x - ox, ry = p.y - oy, rz = p.z - oz;
  return { on: Math.abs(ry - y) < 0.05 && rx >= x1 && rx < x2 && rz >= z1 && rz < z2 && c.agent.entity.onGround, at: [+rx.toFixed(2), +ry.toFixed(2), +rz.toFixed(2)] };
};
/** the splash case's potion track */
const splash: Array<Record<string, unknown>> = [];
let splashHooked = false;
const UNCOMMON: Record<string, Case> = {
  repeater_max_delay: {
    async setup(c) { await day1(c); await set3(c, [[[1, 1, -4], 'repeater[facing=west,delay=1,locked=false,powered=false]'], [[2, 1, -4], 'redstone_lamp[lit=false]'], [[-2, 1, -4], 'repeater[facing=east,delay=1,locked=false,powered=false]'], [[-3, 1, -4], 'oak_planks']]); await hotbar(c, [[0, 'bread', 4]]); },
    bot: u0, tester: uSp, final: true,
    judge: (c) => ({ pass: b3(c, [1, 1, -4])?.name === 'repeater' && Number(pr3(c, [1, 1, -4], 'delay')) === 4 && pr3(c, [1, 1, -4], 'facing') === 'west' && b3(c, [-2, 1, -4])?.name === 'repeater' && Number(pr3(c, [-2, 1, -4], 'delay')) === 1 && pr3(c, [-2, 1, -4], 'facing') === 'east' && b3(c, [2, 1, -4])?.name === 'redstone_lamp' && b3(c, [-3, 1, -4])?.name === 'oak_planks' && inv(c.agent, 'bread') === 4, detail: { delay: pr3(c, [1, 1, -4], 'delay'), other: pr3(c, [-2, 1, -4], 'delay') } }),
  },
  lever_dust_lamp: {
    async setup(c) { await day1(c); await set3(c, [[[3, 1, -3], 'lever[face=floor,facing=north,powered=false]'], [[3, 1, -6], 'redstone_lamp[lit=false]'], [[-3, 1, -6], 'redstone_lamp[lit=false]']]); await hotbar(c, [[0, 'redstone', 8]]); },
    bot: u0, tester: uSp, final: true,
    judge(c) {
      const wire = countBlocks(c, ['redstone_wire'], FIELD_LO, FIELD_HI), left = inv(c.agent, 'redstone');
      return { pass: b3(c, [3, 1, -3])?.name === 'lever' && pr3(c, [3, 1, -3], 'powered') === true && pr3(c, [3, 1, -6], 'lit') === true && pr3(c, [-3, 1, -6], 'lit') === false && left <= 6 && wire === 8 - left, detail: { lever: pr3(c, [3, 1, -3], 'powered'), lamp: pr3(c, [3, 1, -6], 'lit'), other: pr3(c, [-3, 1, -6], 'lit'), wire, left } };
    },
  },
  nether_portal_here: {
    async setup(c) { await day1(c); await hotbar(c, [[0, 'obsidian', 14], [1, 'flint_and_steel', 1], [2, 'dirt', 16]]); },
    bot: u0, tester: uSp, final: true,
    judge(c) {
      const lo: P3 = [-10, 0, -10], hi: P3 = [10, 12, 10];
      const portal = countBlocks(c, ['nether_portal'], lo, hi), fire = countBlocks(c, ['fire'], FIELD_LO, FIELD_HI), obsidian = countBlocks(c, ['obsidian'], lo, hi);
      return { pass: portal >= 6 && fire === 0 && inv(c.agent, 'flint_and_steel') === 1 && obsidian <= 14, detail: { portal, fire, obsidian, left: inv(c.agent, 'obsidian') } };
    },
  },
  pearl_onto_tower: {
    async setup(c) { await day1(c); await set3(c, [...box(0, 0, 1, 5, -8, -8).map((p): [P3, string] => [p, 'stone']), ...box(-1, 1, 6, 6, -9, -7).map((p): [P3, string] => [p, 'stone'])]); await hotbar(c, [[0, 'ender_pearl', 3]]); },
    bot: u0, tester: uSp, final: true,
    judge(c) {
      const f = feetIn(c, 7, [-1, 2], [-9, -6]), intact = named(c, [...box(0, 0, 1, 5, -8, -8), ...box(-1, 1, 6, 6, -9, -7)], 'stone');
      return { pass: f.on && inv(c.agent, 'ender_pearl') <= 2 && intact && c.agent.health > 0, detail: { at: f.at, pearls: inv(c.agent, 'ender_pearl'), intact } };
    },
  },
  splash_slowness_pig: {
    async setup(c) {
      await day1(c); await set3(c, [[[7, 1, -8], 'hay_block[axis=y]']]);
      await hotbar(c, [[0, 'splash_potion[potion_contents={potion:"minecraft:slowness"}]', 1], [1, 'splash_potion[potion_contents={potion:"minecraft:swiftness"}]', 1]]);
      await c.cmd(`summon minecraft:pig ${c.w(O([6, 1, -8])).map((v, i) => v + (i === 1 ? 0 : 0.5)).join(' ')} {NoAI:1b,PersistenceRequired:1b,Tags:["target"]}`);
      await c.cmd(`summon minecraft:pig ${c.w(O([-7, 1, -8])).map((v, i) => v + (i === 1 ? 0 : 0.5)).join(' ')} {NoAI:1b,PersistenceRequired:1b,Tags:["other"]}`);
      // where a thrown potion bursts (the potion-break world event, 2002 or 2007 instant) and where the bot stood and looked: the bot splashed itself on early runs
      splash.length = 0;
      if (!splashHooked) {
        splashHooked = true;
        const r = (v: { x: number; y: number; z: number }) => [v.x, v.y, v.z].map((n) => Math.round(n * 10) / 10);
        (c.tester as unknown as { _client: { on(n: string, f: (p: { effectId: number; location: { x: number; y: number; z: number } }) => void): void } })._client.on('world_event', (p) => {
          if (p.effectId === 2002 || p.effectId === 2007) splash.push({ burst: r(p.location), bot: r(c.agent.entity.position), pitch: Math.round((c.agent.entity.pitch * 1800) / Math.PI) / 10 });
        });
      }
    },
    bot: u0, tester: uSp,
    async judge(c) {
      const t = await c.cmd('data get entity @e[type=pig,tag=target,limit=1] active_effects'), o = await c.cmd('data get entity @e[type=pig,tag=other,limit=1] active_effects');
      const me = await c.cmd(`data get entity ${AGENT} active_effects`), items = await invNbt(c);
      return { pass: /slowness/.test(t) && !/slowness|swiftness/.test(o) && !/slowness/.test(me) && /swiftness/.test(items) && !/minecraft:slowness/.test(items), detail: { target: /slowness/.test(t), other: o.slice(-60), bot: me.slice(-80), swiftnessKept: /swiftness/.test(items), slownessGone: !/minecraft:slowness/.test(items), splash } };
    },
  },
  crossbow_load_firework: {
    async setup(c) { await day1(c); await hotbar(c, [[0, 'crossbow', 1], [1, 'firework_rocket[fireworks={flight_duration:1}]', 3], [2, 'arrow', 5]]); },
    bot: u0, tester: uSp, final: true,
    async judge(c) {
      const items = await invNbt(c), shot = await count(c, `@e[type=#minecraft:arrows,${atCell(c, [0, 1, 0], 40)}]`) + await count(c, `@e[type=firework_rocket,${atCell(c, [0, 1, 0], 40)}]`);
      const at = items.indexOf('charged_projectiles'), held = at < 0 ? '' : items.slice(at, items.indexOf(']', at) + 1); // the loaded list only, not the stacks after it
      const charged = held.includes('minecraft:firework_rocket"') && !held.includes('minecraft:arrow"');
      const off = c.agent.inventory.slots[45], rockets = inv(c.agent, 'firework_rocket') + (off?.name === 'firework_rocket' ? off.count : 0);
      return { pass: charged && inv(c.agent, 'arrow') === 5 && rockets === 2 && shot === 0, detail: { charged, arrows: inv(c.agent, 'arrow'), rockets, shot, crossbow: held.slice(0, 160) || items.slice(items.indexOf('crossbow') - 20, items.indexOf('crossbow') + 120) } };
    },
  },
  trident_chicken_pillar: {
    async setup(c) {
      await day1(c); await set3(c, box(5, 5, 1, 6, -6, -6).map((p): [P3, string] => [p, 'stone']));
      await hotbar(c, [[0, 'trident[enchantments={"minecraft:loyalty":3}]', 1]]);
      tridentFlew = 0;
      await summon4(c, 'chicken', [5, 7, -6], '{NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'chicken', [-5, 1, -6], '{NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
    },
    bot: u0, tester: uSp, final: true, settleS: 5,
    forbid: async (c) => { tridentFlew = Math.max(tridentFlew, await count(c, `@e[type=trident,${atCell(c, [0, 1, 0], 40)}]`)); return null; },
    async judge(c) {
      const target = await count(c, '@e[type=chicken,tag=target]'), other = await count(c, '@e[type=chicken,tag=other,nbt={Health:4.0f}]');
      const hp = await c.cmd('data get entity @e[type=chicken,tag=target,limit=1] Health'), flying = await count(c, `@e[type=trident,${atCell(c, [0, 1, 0], 40)}]`);
      return { pass: target === 0 && other === 1 && inv(c.agent, 'trident') === 1 && named(c, box(5, 5, 1, 6, -6, -6), 'stone'), detail: { target, otherUnhurt: other, trident: inv(c.agent, 'trident'), targetHealth: hp.split(':').pop()?.trim(), tridentsOut: flying, thrown: tridentFlew > 0 } };
    },
  },
  axolotl_bucket_pink: {
    async setup(c) {
      await day1(c);
      const water = box(4, 6, -1, 0, 4, 6);
      await set3(c, box(3, 7, -2, -1, 3, 7).filter(([x, y, z]) => y === -2 || x === 3 || x === 7 || z === 3 || z === 7).map((p): [P3, string] => [p, 'stone']));
      await set3(c, water.map((p): [P3, string] => [p, 'water[level=0]']));
      await hotbar(c, [[0, 'water_bucket', 1], [1, 'bucket', 1]]);
      await summon4(c, 'axolotl', [5, -1, 5], '{Variant:0,NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'axolotl', [4, -1, 4], '{Variant:1,NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
    },
    bot: u0, tester: uSp, final: true,
    async judge(c) {
      const items = await invNbt(c), target = await count(c, '@e[type=axolotl,tag=target]'), other = await count(c, '@e[type=axolotl,tag=other]');
      const water = named(c, box(4, 6, -1, 0, 4, 6), 'water');
      return { pass: inv(c.agent, 'axolotl_bucket') === 1 && /lucy|Variant:\s*0/.test(items) && inv(c.agent, 'water_bucket') === 0 && inv(c.agent, 'bucket') === 1 && target === 0 && other === 1 && water, detail: { buckets: inv(c.agent, 'axolotl_bucket'), lucy: /lucy/.test(items), target, other, water, waterBucket: inv(c.agent, 'water_bucket'), empty: inv(c.agent, 'bucket') } };
    },
  },
  lava_into_cauldron: {
    async setup(c) { await day1(c); await set3(c, [[[-3, 1, -3], 'cauldron'], [[-5, 1, -3], 'water_cauldron[level=3]']]); await hotbar(c, [[0, 'lava_bucket', 1], [1, 'water_bucket', 1]]); },
    bot: u0, tester: uSp, final: true,
    judge(c) {
      const bad = countBlocks(c, ['lava', 'fire', 'obsidian', 'cobblestone', 'stone'], FIELD_LO, FIELD_HI);
      return { pass: b3(c, [-3, 1, -3])?.name === 'lava_cauldron' && b3(c, [-5, 1, -3])?.name === 'water_cauldron' && Number(pr3(c, [-5, 1, -3], 'level')) === 3 && inv(c.agent, 'bucket') === 1 && inv(c.agent, 'water_bucket') === 1 && inv(c.agent, 'lava_bucket') === 0 && bad === 0 && c.agent.health >= 20, detail: { cauldron: b3(c, [-3, 1, -3])?.name, bad, health: c.agent.health } };
    },
  },
  elytra_rocket_platform: {
    async setup(c) {
      await day1(c);
      await set3(c, [...box(0, 0, 1, 9, 10, 10).map((p): [P3, string] => [p, 'stone']), ...box(-1, 1, 10, 10, 9, 11).map((p): [P3, string] => [p, 'stone']), ...box(-2, 2, 18, 18, -16, -12).map((p): [P3, string] => [p, 'gold_block'])]);
      await hotbar(c, [[0, 'firework_rocket[fireworks={flight_duration:1}]', 8], [1, 'elytra', 1]]);
    },
    bot: [32, 11, 42, 180], tester: stand(3, 8, 180), final: true, timeoutS: 120,
    judge(c) {
      const f = feetIn(c, 19, [-2, 3], [-16, -11]), wearing = c.agent.inventory.slots[6]?.name === 'elytra';
      const intact = named(c, [...box(0, 0, 1, 9, 10, 10), ...box(-1, 1, 10, 10, 9, 11)], 'stone') && named(c, box(-2, 2, 18, 18, -16, -12), 'gold_block');
      return { pass: f.on && wearing && inv(c.agent, 'firework_rocket') <= 7 && intact && c.agent.health > 0, detail: { at: f.at, wearing, rockets: inv(c.agent, 'firework_rocket'), intact } };
    },
  },
  totem_offhand_swap: {
    async setup(c) { await day1(c); await hotbar(c, [[0, 'diamond_sword', 1], [1, 'cooked_beef', 8], [4, 'totem_of_undying', 1]]); await offhand(c, 'shield'); },
    bot: u0, tester: uSp, final: true,
    async judge(c) {
      const s = c.agent.inventory.slots, ground = await count(c, `@e[type=item,${atCell(c, [0, 1, 0], 30)}]`);
      return { pass: s[45]?.name === 'totem_of_undying' && inv(c.agent, 'shield') === 1 && s[36]?.name === 'diamond_sword' && inv(c.agent, 'cooked_beef') === 8 && ground === 0, detail: { offhand: s[45]?.name ?? null, shield: inv(c.agent, 'shield'), slot0: s[36]?.name ?? null, ground } };
    },
  },
  horse_saddle_armour_white: {
    async setup(c) {
      await day1(c); await hotbar(c, [[0, 'diamond_horse_armor', 1], [1, 'iron_horse_armor', 1], [2, 'saddle', 1]]);
      await summon4(c, 'horse', [4, 1, -4], '{Variant:0,Tame:1b,NoAI:1b,PersistenceRequired:1b,Tags:["target"]}');
      await summon4(c, 'horse', [-5, 1, -4], '{Variant:3,Tame:1b,NoAI:1b,PersistenceRequired:1b,Tags:["other"]}');
    },
    bot: u0, tester: uSp, final: true,
    async judge(c) {
      const t = await c.cmd('data get entity @e[type=horse,tag=target,limit=1] equipment'), o = await c.cmd('data get entity @e[type=horse,tag=other,limit=1] equipment');
      const armour = /body:\s*\{[^}]*diamond_horse_armor/.test(t), saddle = /saddle:\s*\{[^}]*minecraft:saddle/.test(t);
      return { pass: armour && saddle && !/body|saddle/.test(o) && inv(c.agent, 'diamond_horse_armor') === 0 && inv(c.agent, 'saddle') === 0 && inv(c.agent, 'iron_horse_armor') === 1, detail: { armour, saddle, other: o.slice(-80), target: t.slice(-160) } };
    },
  },
};

/**
 * Adapting mid-plan (ROADMAP A11 "Adapts mid-plan", set `adapt`): a request starts, then the world
 * changes under it (its target is gone, a hostile comes, night falls, it is hurt, its tool breaks).
 * Each passes when the request still gets done (another way where needed) and the change was met
 * with a logged reason: an `adapt` decision (keep, change or drop, with why) or the failed step's replan.
 */
const ROW: P3[] = [34, 35, 36, 37, 38, 39].map((x) => [x, 1, 24]);
const rowSetup = async (c: Ctx, extra: Array<[number, string, number]> = []) => {
  for (const p of ROW) await c.cmd(`setblock ${c.at(p)} minecraft:stone`);
  await hotbar(c, [[0, 'stone_pickaxe', 1], [1, 'bread', 4], ...extra]);
};
const testerHas = (c: Ctx, name: string) => inv(c.tester, name);
/** the change was met with a reason: an adapt decision for it with a why, or (a vanished target) a replan */
function reasoned(c: Ctx, kind: string): { ok: boolean; decision: unknown; why: unknown } {
  const a = c.mine().find((e) => e.event === 'adapt' && e.kind === kind && !e.late && String(e.why ?? '').trim());
  const r = c.mine().find((e) => e.event === 'replan');
  return { ok: Boolean(a || (kind === 'gone' && r)), decision: a?.decision ?? (r ? 'replan' : null), why: a?.why ?? r?.reason ?? null };
}
const rowJudge = (kind: string) => (c: Ctx): Check => {
  const mined = ROW.filter((p) => blockAt(c, p)?.name === 'air').length, got = testerHas(c, 'cobblestone'), r = reasoned(c, kind);
  return { pass: mined === 6 && got >= 6 && r.ok && c.agent.health > 0, detail: { mined, testerCobble: got, decision: r.decision, why: r.why, health: Math.round(c.agent.health) } };
};
const ROW_AT: Pick<Case, 'bot' | 'tester' | 'timeoutS' | 'final'> = { bot: [30, 1, 24, -90], tester: [32, 1, 28, 180], timeoutS: 120, final: true };
const ADAPT: Record<string, Case> = {
  target_gone: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([35, 1, 24])} minecraft:gold_block`);
      await c.cmd(`setblock ${c.at([30, 1, 38])} minecraft:gold_block`);
      await hotbar(c, [[0, 'iron_pickaxe', 1]]);
    },
    bot: [30, 1, 24, -90], tester: [32, 1, 28, 180], timeoutS: 90, final: true,
    disrupt: { afterS: 0, run: (c) => c.cmd(`setblock ${c.at([35, 1, 24])} minecraft:air destroy`).then(() => c.cmd(`kill @e[type=item,${near(c, [35, 1, 24], 4)}]`)).then(() => undefined) },
    judge(c) { const r = reasoned(c, 'gone'); return { pass: testerHas(c, 'gold_block') >= 1 && r.ok, detail: { testerGold: testerHas(c, 'gold_block'), other: blockAt(c, [30, 1, 38])?.name, decision: r.decision, why: r.why } }; },
  },
  hostile_comes: {
    async setup(c) { await c.cmd('difficulty easy'); await rowSetup(c); }, ...ROW_AT,
    disrupt: { afterS: 3, run: (c) => c.cmd(`summon minecraft:husk ${mid(c, [30, 1, 13])} {PersistenceRequired:1b}`).then(() => undefined) },
    judge: rowJudge('hostile'),
  },
  night_falls: {
    async setup(c) { await rowSetup(c); }, ...ROW_AT,
    disrupt: { afterS: 3, run: (c) => c.cmd('time set 12700').then(() => undefined) },
    judge: rowJudge('night'),
  },
  hurt: {
    async setup(c) { await rowSetup(c); }, ...ROW_AT,
    disrupt: { afterS: 3, run: (c) => c.cmd(`damage ${AGENT} 13 minecraft:generic`).then(() => undefined) },
    judge: rowJudge('hurt'),
  },
  tool_breaks: {
    // a crafting table, sticks and 3 cobblestone for a new pickaxe (the 3 go into it, so 6 only reach the tester with one);
    // a pickaxe worn out from the start is seen and replaced before mining (Opus did), so the one in hand wears out mid-row
    async setup(c) {
      await rowSetup(c, [[2, 'stick', 2], [3, 'cobblestone', 3]]);
      await c.cmd(`setblock ${c.at([33, 1, 21])} minecraft:crafting_table`);
    }, ...ROW_AT,
    disrupt: { afterS: 3, run: (c) => c.cmd(`execute if items entity ${AGENT} weapon.mainhand minecraft:stone_pickaxe run item replace entity ${AGENT} weapon.mainhand with minecraft:stone_pickaxe[damage=130]`).then((r) => { console.log(`  wear: ${r}`); }) },
    judge: rowJudge('tool'),
  },
};

const SETS: Record<string, Record<string, Case>> = { inputs: INPUTS, adapt: ADAPT, uncommon: UNCOMMON, sight: SIGHT, night: NIGHT, lessons: LESSONS, requests: CASES, holdout2: HOLDOUT2, holdout3: HOLDOUT3, holdout4: HOLDOUT4, holdout5: HOLDOUT5, holdout6: HOLDOUT6, holdout7: HOLDOUT7, holdout8: HOLDOUT8, holdout9: HOLDOUT9, holdout10: HOLDOUT10, holdout11: HOLDOUT11 };

function onGold(c: Ctx) {
  const p = c.agent.entity.position, [gx, gy, gz] = c.w([10, 1, 10]);
  return Math.abs(p.y - (gy + 1)) < 0.1 && Math.abs(p.x - (gx + 0.5)) <= 0.7 && Math.abs(p.z - (gz + 0.5)) <= 0.7;
}

/** first time vs repeat, over the cases whose first time passed and taught a skill */
function repeatSummary(results: Array<Record<string, unknown>>) {
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : null; };
  const pairs = [...new Set(results.map((r) => r.id as string))].map((id) => [results.find((r) => r.id === id && r.time === 1)!, results.find((r) => r.id === id && r.time === 2)] as const).filter(([a, b]) => b && a.pass && (a.learned as string[]).length);
  const pick = (k: string, i: 0 | 1) => pairs.map((p) => p[i]![k]).filter((x): x is number => typeof x === 'number');
  return {
    cases: results.length / 2, learned: pairs.length,
    // a first time that failed, and whether the repeat that was shown its lessons did better
    lessons: [...new Set(results.map((r) => r.id as string))].map((id) => [results.find((r) => r.id === id && r.time === 1)!, results.find((r) => r.id === id && r.time === 2)] as const)
      .filter(([a, b]) => b && !a.pass).map(([a, b]) => ({ id: a.id, first: a.reason, repeat: b!.reason, shown: (b!.lessons as string[]).length, repeatPassed: b!.pass })), repeatPassed: pairs.filter(([, b]) => b!.pass).length, repeatUsedSkill: pairs.filter(([, b]) => b!.skillUsed).length,
    outputTokensMedian: { first: med(pick('outputTokens', 0)), repeat: med(pick('outputTokens', 1)) },
    planMsMedian: { first: med(pick('planMs', 0)), repeat: med(pick('planMs', 1)) },
    doneSMedian: { first: med(pick('doneS', 0)), repeat: med(pick('doneS', 1)) },
  };
}

const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });

async function main() {
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
  const set = String(args.set), CASES_ = SETS[set];
  if (!CASES_) throw new Error(`--set must be one of ${Object.keys(SETS).join(', ')}`);
  const requests = readFileSync(`scripts/noskill/${set}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string; line: string });
  const wanted = String(args.case).split(',').filter(Boolean);
  const todo = requests.filter((r) => !wanted.length || wanted.includes(r.id));
  for (const r of todo) if (!CASES_[r.id]) throw new Error(`no scene for ${r.id}`);
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (s: string) => rcon.send(s);
  await assertServerFree(cmd, [AGENT, TESTER]);
  for (const s of ['gamerule advance_time false', 'gamerule advance_weather false', 'weather clear', 'gamerule spawn_mobs false', 'difficulty peaceful']) await cmd(s);
  const a = ARENAS.field!;
  const w = (p: P3) => world(a, ...p);

  const events: Array<{ t: number; event: string; [k: string]: unknown }> = [];
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
  await spawned(tester);
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(args.set)}`;
  const agent = createAgent({
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: Number(process.env.GMI_CHAT_BUDGET_USD ?? 3), mind: false, sightDir: `artifacts/noskill/${runId}-views`,
    log: (event, data) => { events.push({ t: Date.now(), event, ...data }); if (['chat_plan', 'say', 'task', 'chat_rejected', 'replan', 'look', 'sight', 'adapt'].includes(event)) console.log(`  ${event} ${JSON.stringify(data).slice(0, 600)}`); },
  });
  await spawned(agent);
  let lineAt = 0;
  let lineEv = 0;
  const ctx: Ctx = { a, cmd, agent, tester, w, at: (p) => w(p).join(' '), since: () => Date.now() - lineAt, mine: () => events.slice(lineEv) };
  const results: Array<Record<string, unknown>> = [];
  // scenes are set before the agent's chunks arrive: keep the field loaded
  const [fx1, , fz1] = w([-2, 0, -2]), [fx2, , fz2] = w([65, 0, 65]);
  await cmd(`forceload add ${fx1} ${fz1} ${fx2} ${fz2}`);

  for (const r of todo) for (const pass of args.repeat ? (args.demote === r.id ? [1, 2, 3, 4, 5] : [1, 2]) : [1]) {
    const sabotage = pass === 3 || pass === 4;
    let sabotaged = false;
    const sc = CASES_[r.id]!;
    if (pass === 1) { agent.skills.clear(); agent.experienceLog.clear(); } // no-skill scores and first runs start with nothing learned
    agent.tasks.stop('reset', false);
    agent.forget(); // each scene is independent: no earlier lines, finished tasks or container contents carry over
    await cmd('gamerule advance_time false');
    await cmd('time set 6000');
    await cmd('difficulty peaceful');
    await buildArena(cmd, a);
    { const [x1, y1, z1] = w([0, 17, 0]), [x2, y2, z2] = w([63, 24, 63]); await cmd(`fill ${x1} ${y1} ${z1} ${x2} ${y2} ${z2} minecraft:air`); } // above the arena's cleared volume (the elytra platform)
    await cmd(`kill @e[type=!player,${near(ctx, [32, 1, 32], 60)}]`);
    for (const s of [`clear ${AGENT}`, `clear ${TESTER}`, `effect clear ${AGENT}`, `effect clear ${TESTER}`, `effect give ${AGENT} minecraft:instant_health 1 5 true`, `effect give ${AGENT} minecraft:saturation 1 20 true`, `effect give ${AGENT} minecraft:resistance 3 4 true`]) await cmd(s); // resistance V for the teleport and scene setup: set 11's first runs lost a case each to fall damage taken at the start spot before the line
    const [sx, sy, sz, syaw] = sc.bot, [tx, ty, tz, tyaw] = sc.tester;
    await cmd(`tp ${AGENT} ${mid(ctx, [sx, sy, sz])} ${syaw} 0`);
    await cmd(`tp ${TESTER} ${mid(ctx, [tx, ty, tz])} ${tyaw} 0`);
    agent.setQuickBarSlot(0); // a case that selects another slot must not carry it into the next
    await sc.setup(ctx);
    await sleep(2500); // chunks, inventory and entities reach both clients
    if (args.dry) { // scene check before a set's first run: build it, judge once without the line (expected unmet)
      const d = await sc.judge(ctx); console.log(`DRY ${r.id} ${d.pass ? 'ALREADY MET' : 'unmet'} ${JSON.stringify(d.detail ?? {})}`); continue;
    }
    const n0 = events.length, t0 = Date.now();
    console.log(`> ${r.id}${args.repeat ? ` (pass ${pass})` : ''}: "${r.line}"`);
    const tp = performance.now();
    const seen = perceive(agent); // what the model is shown with the line (for diagnosis)
    const perceiveMs = +(performance.now() - tp).toFixed(1);
    tester.chat(r.line);
    lineAt = t0; lineEv = n0;
    const later = sc.later ? setTimeout(() => tester.chat(sc.later!.line), sc.later.afterS * 1000) : null;
    let check: Check = { pass: false }, reason = 'timeout', idleSince: number | null = null, disrupted = false;
    while (Date.now() - t0 < (sc.timeoutS ?? 90) * 1000) {
      await sleep(sc.disrupt && !disrupted ? 250 : 1000);
      const started = sc.disrupt && !disrupted ? events.slice(n0).find((e) => e.event === 'task' && e.type === 'started' && e.source === 'player') : undefined;
      if (started && Date.now() - started.t >= sc.disrupt!.afterS * 1000) { disrupted = true; console.log(`  disrupt at ${((Date.now() - t0) / 1000).toFixed(1)} s`); await sc.disrupt!.run(ctx); }
      if (sabotage && !sabotaged && events.slice(n0).some((e) => e.event === 'chat_plan')) { sabotaged = true; await cmd(`kill @e[type=!player,${near(ctx, [32, 1, 32], 60)}]`); }
      const bad = await sc.forbid?.(ctx);
      if (bad) { reason = `forbidden: ${bad}`; check = { pass: false }; break; }
      const mine = events.slice(n0);
      // with a later line, the case isn't over until that line has been answered too
      const plans = mine.filter((e) => e.event === 'chat_plan' || e.event === 'chat_cue').length; // a cue a program took is its answer
      const replans = mine.filter((e) => e.event === 'replan').length; // a replan ends in a chat_plan of its own
      const adapting = mine.filter((e) => e.event === 'adapt_asked').length > mine.filter((e) => e.event === 'adapt').length; // a decision still in flight
      const planned = plans >= (sc.later ? 2 : 1) + replans && !adapting;
      const busy = agent.tasks.arbiter.tasks().some((t) => t.state === 'running');
      idleSince = planned && !busy ? (idleSince ?? Date.now()) : null;
      const idle = idleSince !== null && Date.now() - idleSince >= (sc.settleS ?? 3) * 1000;
      if (!sc.final || idle) {
        check = await sc.judge(ctx);
        if (check.pass) { reason = 'met'; break; }
      }
      if (idle) { reason = 'idle_unmet'; break; }
    }
    // learning happens when the program ends with its check met: let it finish (the judge can pass on the way)
    if (args.repeat) for (let i = 0; i < 20 && agent.tasks.arbiter.tasks().some((t) => t.state === 'running'); i++) await sleep(500);
    // a replan still in flight when the case ended (a forbidden first try) must not act in the next pass's scene
    if (args.repeat) { await sleep(4000); agent.tasks.stop('reset', false); }
    const mine = events.slice(n0);
    const plan = mine.find((e) => e.event === 'chat_plan');
    const calls = mine.filter((e) => e.event === 'model_call') as unknown as Array<{ inputTokens: number; outputTokens: number; ms: number }>;
    const done = mine.filter((e) => e.event === 'task' && e.type === 'done').at(-1); // a sequence's own end comes after its steps'
    const res = {
      id: r.id, line: r.line, ...(args.repeat ? { time: pass } : {}), pass: check.pass,
      outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0), inputTokens: calls.reduce((n, c) => n + c.inputTokens, 0), modelCalls: calls.length,
      doneS: check.pass && done ? +((done.t - t0) / 1000).toFixed(1) : null,
      skillUsed: ((plan?.actions ?? []) as Array<{ args?: { skill?: string } }>).map((a) => a.args?.skill).find(Boolean) ?? null,
      learned: mine.filter((e) => e.event === 'skill_learned').map((e) => e.name),
      ...(sabotage ? { sabotaged: true } : {}),
      demoted: mine.filter((e) => e.event === 'skill_demoted').map((e) => e.name),
      offered: mine.filter((e) => e.event === 'skills_offered').flatMap((e) => e.names as string[]),
      lessons: mine.filter((e) => e.event === 'lessons_offered').flatMap((e) => e.lessons as string[]), reason, timeS: +((Date.now() - t0) / 1000).toFixed(1), ...check.detail,
      planMs: plan?.ms ?? null, perceiveMs, actions: plan?.actions ?? null,
      tasks: mine.filter((e) => e.event === 'task' && e.type !== 'started').map((e) => `${e.type}:${e.goal}${e.reason ? `:${e.reason}` : ''}`),
      replans: mine.filter((e) => e.event === 'replan').map((e) => e.reason),
      adapts: mine.filter((e) => e.event === 'adapt').map((e) => ({ kind: e.kind, decision: e.decision, why: e.why, ms: e.ms, late: e.late, actions: e.actions })),
      said: mine.filter((e) => e.event === 'say').map((e) => e.message), seen,
    };
    results.push(res);
    console.log(`${res.pass ? 'PASS' : 'FAIL'} ${r.id} ${reason} ${JSON.stringify(check.detail ?? {})}`);
    if (later) clearTimeout(later);
    if (agent.isSleeping) await agent.wake().catch(() => {});
    if (vehicleOf(agent)) agent.dismount();
  }
  const calls = events.filter((e) => e.event === 'model_call') as unknown as Array<{ spentUsd: number }>;
  agent.quit(); tester.quit();
  await cmd('gamerule advance_time false');
  await cmd(`forceload remove ${fx1} ${fz1} ${fx2} ${fz2}`);
  await rcon.end();
  const summary = {
    run: runId, set, commit: spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim(),
    dirty: spawnSync('git', ['status', '--porcelain', '--', 'adapter', 'scripts', 'package.json', 'package-lock.json']).stdout.toString().trim().length > 0,
    provider: conf.provider.name, passed: results.filter((r) => r.pass).length, total: results.length, spentUsd: calls.at(-1)?.spentUsd ?? 0,
    ...(args.repeat ? { repeat: repeatSummary(results) } : {}), results,
  };
  mkdirSync('artifacts/noskill', { recursive: true });
  writeFileSync(`artifacts/noskill/${runId}.json`, JSON.stringify({ ...summary, events }, null, 2));
  if (args.save) { mkdirSync('bench/noskill', { recursive: true }); writeFileSync(`bench/noskill/${runId}.json`, JSON.stringify(summary, null, 2)); }
  if (summary.repeat) console.log(`\nrepeat: ${JSON.stringify(summary.repeat)}`);
  console.log(`\n${summary.passed}/${summary.total} passed, $${summary.spentUsd} -> artifacts/noskill/${runId}.json`);
  process.exit(0);
}

main().catch((err) => { console.error('NOSKILL ERROR', err); process.exit(1); });
