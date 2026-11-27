/**
 * Held-out "no skill needed" set (ROADMAP A11): requests no chat skill covers, said in chat by a
 * scripted player to the full agent on the live model, judged from world state. The requests and
 * their scenes and success checks are `scripts/noskill/requests.jsonl`, written by an agent that saw
 * only the `run` tool's description (not `act/program.ts`); this file only builds each scene and
 * automates its check. The mind loop is off, so only the request is judged.
 *
 *   npm run noskill -- [--case id,id] [--save]   (needs AI_PLAYER_ANTHROPIC_API_KEY; about 1-2 cents)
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
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'Sol_Ask', TESTER = 'Tester';
const { values: args } = parseArgs({ options: { case: { type: 'string', default: '' }, save: { type: 'boolean', default: false } } });

type P3 = [number, number, number];
interface Check { pass: boolean; detail?: Record<string, unknown> }
interface Ctx { a: typeof ARENAS.field; cmd: (c: string) => Promise<string>; agent: AgentBot; tester: Bot; w: (p: P3) => P3; at: (p: P3) => string }
interface Case {
  timeoutS?: number;
  /** blocks and entities (field-relative), the agent's inventory, time */
  setup: (c: Ctx) => Promise<void>;
  sol: [number, number, number, number]; // x y z yaw (Minecraft degrees: 0 south, 90 west, 180 north, -90 east)
  tester: [number, number, number, number];
  /** checked every second; the case passes as soon as it holds (or at the end, `final`) */
  judge: (c: Ctx) => Promise<Check> | Check;
  /** judge only once the agent is idle (a condition that must hold at the end, not pass on the way) */
  final?: boolean;
  /** checked every second; returning a reason fails the case at once */
  forbid?: (c: Ctx) => string | null;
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
    sol: [37, 1, 27, 90], tester: [32, 1, 30, 180],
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
    sol: [17, 1, 20, -90], tester: [21, 1, 22, 135],
    judge: (c) => ({ pass: blockAt(c, [20, 2, 20])?.name === 'torch' && blockAt(c, [20, 1, 20])?.name === 'gold_block' && inv(c.agent, 'torch') === 3, detail: { above: blockAt(c, [20, 2, 20])?.name, torches: inv(c.agent, 'torch') } }),
  },
  pillar_on_red_wool: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([40, 1, 40])} minecraft:red_wool`);
      await give(c, [['cobblestone', 10]]);
    },
    sol: [36, 1, 40, -90], tester: [42, 1, 43, 135],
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
    sol: [40, 1, 22, -90], tester: [43, 1, 23, -135],
    judge: (c) => ({ pass: prop(c, [45, 1, 21], 'powered') === true && prop(c, [45, 1, 20], 'lit') === true, detail: { lever: prop(c, [45, 1, 21], 'powered'), lamp: prop(c, [45, 1, 20], 'lit') } }),
  },
  sleep_in_bed: {
    async setup(c) {
      await c.cmd('time set 13000');
      await c.cmd(`setblock ${c.at([30, 1, 40])} minecraft:red_bed[part=foot,facing=south]`);
      await c.cmd(`setblock ${c.at([30, 1, 41])} minecraft:red_bed[part=head,facing=south]`);
    },
    sol: [27, 1, 37, -45], tester: [32, 1, 38, 45],
    judge: (c) => ({ pass: c.agent.isSleeping, detail: { sleeping: c.agent.isSleeping } }),
  },
  gear_up_armor_shield: {
    async setup(c) {
      const items = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield', 'iron_sword'];
      for (const [i, it] of items.entries()) await c.cmd(`item replace entity ${AGENT} inventory.${i} with minecraft:${it}`);
    },
    sol: [32, 1, 32, -90], tester: [34, 1, 32, 90],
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
    sol: [12, 1, 36, -45], tester: [17, 1, 42, 135],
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
    sol: [35, 1, 12, -90], tester: [43, 1, 14, 90],
    judge: (c) => ({ pass: vehicleOf(c.agent)?.name === 'oak_boat', detail: { vehicle: vehicleOf(c.agent)?.name ?? null } }),
  },
  shear_white_sheep: {
    async setup(c) {
      await c.cmd(`summon minecraft:sheep ${mid(c, [24, 1, 30])} {NoAI:1b,Color:0b,PersistenceRequired:1b}`);
      await c.cmd(`summon minecraft:sheep ${mid(c, [26, 1, 30])} {NoAI:1b,Color:15b,PersistenceRequired:1b}`);
      await c.cmd(`item replace entity ${AGENT} hotbar.3 with minecraft:shears`);
      await c.cmd(`item replace entity ${AGENT} hotbar.0 with minecraft:bread 2`);
    },
    sol: [20, 1, 30, -90], tester: [25, 1, 33, 180],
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
    sol: [22, 1, 47, 0], tester: [25, 1, 47, 45],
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
    sol: [16, 1, 14, 135], tester: [14, 1, 12, -45],
    forbid: (c) => (c.agent.time.timeOfDay < 12540 && onGold(c) ? `on the gold block at time ${c.agent.time.timeOfDay}` : null),
    judge: (c) => ({ pass: c.agent.time.timeOfDay >= 12540 && onGold(c), detail: { time: c.agent.time.timeOfDay, pos: c.agent.entity.position.toArray().map((v) => +v.toFixed(2)) } }),
  },
  toss_flesh_in_hole: {
    async setup(c) {
      await c.cmd(`setblock ${c.at([50, -2, 50])} minecraft:stone`);
      await c.cmd(`setblock ${c.at([50, 0, 50])} minecraft:air`);
      await give(c, [['rotten_flesh', 10], ['bread', 3]]);
    },
    sol: [45, 1, 47, -90], tester: [52, 1, 50, 90],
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

function onGold(c: Ctx) {
  const p = c.agent.entity.position, [gx, gy, gz] = c.w([10, 1, 10]);
  return Math.abs(p.y - (gy + 1)) < 0.1 && Math.abs(p.x - (gx + 0.5)) <= 0.7 && Math.abs(p.z - (gz + 0.5)) <= 0.7;
}

const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });

async function main() {
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs AI_PLAYER_ANTHROPIC_API_KEY (env or .env.local)');
  const requests = readFileSync('scripts/noskill/requests.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string; line: string });
  const wanted = String(args.case).split(',').filter(Boolean);
  const todo = requests.filter((r) => !wanted.length || wanted.includes(r.id));
  for (const r of todo) if (!CASES[r.id]) throw new Error(`no scene for ${r.id}`);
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
  const agent = createAgent({
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.5, mind: false,
    log: (event, data) => { events.push({ t: Date.now(), event, ...data }); if (['chat_plan', 'say', 'task', 'chat_rejected'].includes(event)) console.log(`  ${event} ${JSON.stringify(data).slice(0, 600)}`); },
  });
  await spawned(agent);
  const ctx: Ctx = { a, cmd, agent, tester, w, at: (p) => w(p).join(' ') };
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const results: Array<Record<string, unknown>> = [];
  // scenes are set before the agent's chunks arrive: keep the field loaded
  const [fx1, , fz1] = w([-2, 0, -2]), [fx2, , fz2] = w([65, 0, 65]);
  await cmd(`forceload add ${fx1} ${fz1} ${fx2} ${fz2}`);

  for (const r of todo) {
    const sc = CASES[r.id]!;
    agent.tasks.stop('reset', false);
    await cmd('gamerule advance_time false');
    await cmd('time set 6000');
    await buildArena(cmd, a);
    await cmd(`kill @e[type=!player,${near(ctx, [32, 1, 32], 60)}]`);
    for (const s of [`clear ${AGENT}`, `clear ${TESTER}`, `effect give ${AGENT} minecraft:instant_health 1 5 true`, `effect give ${AGENT} minecraft:saturation 1 20 true`]) await cmd(s);
    const [sx, sy, sz, syaw] = sc.sol, [tx, ty, tz, tyaw] = sc.tester;
    await cmd(`tp ${AGENT} ${mid(ctx, [sx, sy, sz])} ${syaw} 0`);
    await cmd(`tp ${TESTER} ${mid(ctx, [tx, ty, tz])} ${tyaw} 0`);
    await sc.setup(ctx);
    await sleep(2500); // chunks, inventory and entities reach both clients
    const n0 = events.length, t0 = Date.now();
    console.log(`> ${r.id}: "${r.line}"`);
    tester.chat(r.line);
    let check: Check = { pass: false }, reason = 'timeout', idleSince: number | null = null;
    while (Date.now() - t0 < (sc.timeoutS ?? 90) * 1000) {
      await sleep(1000);
      const bad = sc.forbid?.(ctx);
      if (bad) { reason = `forbidden: ${bad}`; check = { pass: false }; break; }
      const mine = events.slice(n0);
      const planned = mine.some((e) => e.event === 'chat_plan');
      const busy = agent.tasks.arbiter.tasks().some((t) => t.state === 'running');
      idleSince = planned && !busy ? (idleSince ?? Date.now()) : null;
      const idle = idleSince !== null && Date.now() - idleSince >= 3000;
      if (!sc.final || idle) {
        check = await sc.judge(ctx);
        if (check.pass) { reason = 'met'; break; }
      }
      if (idle) { reason = 'idle_unmet'; break; }
    }
    const mine = events.slice(n0);
    const plan = mine.find((e) => e.event === 'chat_plan');
    const res = {
      id: r.id, line: r.line, pass: check.pass, reason, timeS: +((Date.now() - t0) / 1000).toFixed(1), ...check.detail,
      planMs: plan?.ms ?? null, actions: plan?.actions ?? null,
      tasks: mine.filter((e) => e.event === 'task' && e.type !== 'started').map((e) => `${e.type}:${e.goal}${e.reason ? `:${e.reason}` : ''}`),
      said: mine.filter((e) => e.event === 'say').map((e) => e.message),
    };
    results.push(res);
    console.log(`${res.pass ? 'PASS' : 'FAIL'} ${r.id} ${reason} ${JSON.stringify(check.detail ?? {})}`);
    if (agent.isSleeping) await agent.wake().catch(() => {});
    if (vehicleOf(agent)) agent.dismount();
  }
  const calls = events.filter((e) => e.event === 'model_call') as unknown as Array<{ spentUsd: number }>;
  agent.quit(); tester.quit();
  await cmd('gamerule advance_time false');
  await cmd(`forceload remove ${fx1} ${fz1} ${fx2} ${fz2}`);
  await rcon.end();
  const summary = {
    run: runId, commit: spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim(),
    dirty: spawnSync('git', ['status', '--porcelain']).stdout.toString().trim().length > 0,
    provider: conf.provider.name, passed: results.filter((r) => r.pass).length, total: results.length, spentUsd: calls.at(-1)?.spentUsd ?? 0, results,
  };
  mkdirSync('artifacts/noskill', { recursive: true });
  writeFileSync(`artifacts/noskill/${runId}.json`, JSON.stringify({ ...summary, events }, null, 2));
  if (args.save) { mkdirSync('bench/noskill', { recursive: true }); writeFileSync(`bench/noskill/${runId}.json`, JSON.stringify(summary, null, 2)); }
  console.log(`\n${summary.passed}/${summary.total} passed, $${summary.spentUsd} -> artifacts/noskill/${runId}.json`);
  process.exit(0);
}

main().catch((err) => { console.error('NOSKILL ERROR', err); process.exit(1); });
