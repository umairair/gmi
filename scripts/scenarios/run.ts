/**
 * General behaviour scenario harness (A0): the movement harness's setup (disposable server, arenas,
 * a scripted Tester player) plus controlled inventory, armour, hunger, summoned mobs and time of day,
 * with pass/fail predicates over task events and tick samples. Same artifact format as the
 * movement harness: artifacts/scenarios/<run>/<scenario>-<rep>.json and summary.json;
 * --save-summary also writes bench/scenarios/<run>.json (committed).
 *
 *   npm run scenarios -- [--scenario eat_follow,eat_goto,stop_now,fight_zombie,friendly_fire,death_respawn,lava_escape,ambush,night_follow,hazard_*,guard_bodyguard,guard_companion,protect_trip,co_mine,far_stone,gather_logs,protect_logs,protect_stone,travel_pit,travel_pit_program,travel_pit_come,travel_wall,travel_ledge,travel_gap,travel_planks,travel_refused,craft_pickaxe,gather_hungry,stone_pickaxe,mine_iron,mine_iron_hidden,tunnel_night,iron_pickaxe,give_items,chest_store,chest_take,program_basics,program_aquifer,program_stair_drop,approach_distance,sleep_bed,body_inputs,craft_prim,anvil_rename,enchant_pickaxe,smithing_netherite,grindstone_clean,stonecutter_bricks,loom_banner,brew_awkward,trade_villager,fish_pool,shield_bow,boat_steer,tag_swing_get,furnace_take,sign_write,ride_horse,minecart_ride,lectern_read,cartography_zoom,crafter_fill,beacon_power,write_book,elytra_glide,input_crit,input_bow_strafe,input_bridge] [--reps 3] [--save-summary] [--style human|expert|unrestrained]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { Locomotion } from '../../adapter/src/locomotion/controller.ts';
import { startRecording, type TickSample } from '../../adapter/src/locomotion/telemetry.ts';
import { wrap as wrapRad, yawTo } from '../../adapter/src/locomotion/motion.ts';
import { fixSprintPacket } from '../../adapter/src/locomotion/physics-fix.ts';
import { TaskRuntime, type RespawnEvent } from '../../adapter/src/tasks/runtime.ts';
import { respawnLine } from '../../adapter/src/agent.ts';
import type { TaskEvent } from '../../adapter/src/tasks/arbiter.ts';
import { SLOT as COMBAT_SLOT, type AttackLog } from '../../adapter/src/tasks/combat.ts';
import type { WorkLog } from '../../adapter/src/tasks/gather.ts';
import { countOf } from '../../adapter/src/tasks/acquire.ts';
import { ARENAS, buildArena, EARTHWORKS, ensureArenas, world, type Arena } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';
import { DEFAULT_STYLE, STYLES, type StyleName } from '../../adapter/src/playstyle.ts';
import { chestProgram, giveProgram } from '../../adapter/src/act/builtins.ts';
import { validateProgram, type Program } from '../../adapter/src/act/program.ts';
import { canonicalItem, knownItem } from '../../adapter/src/chat/tools.ts';
import { attachGod, setGod } from '../../adapter/src/act/god.ts';

const VERSION = '1.21.11';
const AGENT_NAME = 'GMI_Bench';
const TESTER_NAME = 'Tester';
const PORT = Number(process.env.MC_PORT ?? 25565);
const LOCK = '.local/movement-harness.lock'; // one harness on the server at a time, whichever kind

const { values: args } = parseArgs({
  options: {
    scenario: { type: 'string', default: '' },
    reps: { type: 'string', default: '1' },
    'save-summary': { type: 'boolean', default: false },
    label: { type: 'string', default: '' },
    'allow-players': { type: 'boolean', default: false },
    style: { type: 'string', default: DEFAULT_STYLE },
  },
});

interface Ctx {
  agent: Bot; tester: Bot; loco: Locomotion; rt: TaskRuntime; cmd: (c: string) => Promise<string>; events: Array<{ tick: number; ev: TaskEvent }>; tick: () => number; resetTick: () => void;
  /** melee hits the agent sent, hits players took from the agent, explosions seen, agent deaths (reset per run) */
  /** locomotion mode/plan/failure events (for diagnosis) */
  loco_: Array<{ at: number; ev: string; data: unknown }>;
  /** blocks mined, items crafted, blocks placed by the gather skill */
  work: Array<WorkLog & { at: number }>;
  attacks: Array<AttackLog & { at: number }>; friendlyHits: Array<{ at: number; victim: string }>; explosions: number[]; deaths: number[];
}
interface Outcome { pass: boolean; reason: string; extra?: Record<string, unknown> }
interface Running { done: () => boolean; evaluate: (s: TickSample[]) => Outcome; onTick?: () => void; cleanup?: () => void }
interface Scenario { name: string; arena: string; timeoutS: number; /** god mode: the agent knows the world through the world mod for this run (act/god.ts) */ god?: boolean; /** the run consumes the arena (mining): rebuild it first */ rebuild?: boolean; /** damage is part of the scenario (fights): pass doesn't require 0 hp lost */ allowDamage?: boolean; setup: (c: Ctx, a: Arena) => Promise<void>; run: (c: Ctx, a: Arena) => Promise<Running> }

const v = (a: Arena, p: [number, number, number]) => new Vec3(...world(a, p[0] + 0.5, p[1], p[2] + 0.5));

// ---- controlled state -------------------------------------------------------------------------

async function setInventory(c: Ctx, items: Array<[string, number]>, hold?: string) {
  await c.cmd(`clear ${c.agent.username}`);
  for (const [it, n] of items) await c.cmd(`give ${c.agent.username} minecraft:${it} ${n}`);
  await c.agent.waitForTicks(5);
  if (hold) {
    const it = c.agent.inventory.items().find((i) => i.name === hold);
    if (it) await c.agent.equip(it, 'hand');
  }
}

/** Drain food to <= target with a strong hunger effect, then clear it. */
async function drainFood(c: Ctx, target: number) {
  await c.cmd(`effect give ${c.agent.username} minecraft:hunger 10 250 true`);
  const t0 = Date.now();
  while (c.agent.food > target && Date.now() - t0 < 12_000) await sleep(25);
  await c.cmd(`effect clear ${c.agent.username} minecraft:hunger`);
  if (c.agent.food > target) throw new Error(`could not drain food to ${target} (food ${c.agent.food})`);
}

async function place(c: Ctx, bot: Bot, pos: Vec3, facing: Vec3) {
  const yawDeg = (-Math.atan2(facing.x - pos.x, facing.z - pos.z) * 180) / Math.PI;
  await c.cmd(`tp ${bot.username} ${pos.x.toFixed(2)} ${pos.y.toFixed(2)} ${pos.z.toFixed(2)} ${yawDeg.toFixed(1)} 0`);
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) {
    const p = bot.entity?.position;
    if (p && bot.entity.onGround && p.distanceTo(pos) < 1.5 && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.01) { await bot.waitForTicks(10); return; }
    await sleep(50);
  }
  throw new Error(`${bot.username} did not settle near ${pos}`);
}

// ---- mobs and night ---------------------------------------------------------------------------------

const ARMOUR: Array<[string, string]> = [['armor.head', 'helmet'], ['armor.chest', 'chestplate'], ['armor.legs', 'leggings'], ['armor.feet', 'boots']];
async function armour(c: Ctx, tier: string) {
  for (const [slot, piece] of ARMOUR) await c.cmd(`item replace entity ${c.agent.username} ${slot} with minecraft:${tier}_${piece}`);
}

/** Remove every non-player entity (mobs, drops, arrows) around the arena. */
async function clearMobs(c: Ctx, a: Arena) {
  const [x, y, z] = world(a, a.size.x / 2, 1, a.size.z / 2);
  await c.cmd(`kill @e[type=!minecraft:player,x=${x},y=${y},z=${z},distance=..90]`);
}

/** Summon a mob (an NBT tag skips vanilla's random spawn gear: no babies, jockeys or armour) and wait until the agent perceives it. */
async function summon(c: Ctx, mob: string, at: Vec3, nbt = '{PersistenceRequired:1b}'): Promise<number> {
  const seen = new Promise<number>((resolve, reject) => {
    const to = setTimeout(() => { c.agent.removeListener('entitySpawn', on); reject(new Error(`${mob} not seen after summon`)); }, 3000);
    const on = (e: { id: number; name?: string; position: Vec3 }) => {
      if (e.name === mob && e.position.distanceTo(at) < 2) { clearTimeout(to); c.agent.removeListener('entitySpawn', on); resolve(e.id); }
    };
    c.agent.on('entitySpawn', on);
  });
  await c.cmd(`summon minecraft:${mob} ${at.x.toFixed(2)} ${at.y.toFixed(2)} ${at.z.toFixed(2)} ${nbt}`);
  return seen;
}

/**
 * One mob against the agent at night: iron sword and full iron armour, the tester out of it
 * (creative, so mobs ignore it). The mob appears 10 blocks behind the agent. Pass: the mob dies,
 * the agent doesn't, and no creeper explodes. `lookTicks`: from the mob appearing to the agent's
 * yaw (sent to the server every tick) within 20 degrees of it (A2).
 */
interface FightPlace { name: string; arena: string; agent: [number, number, number]; facing: [number, number, number]; mob: [number, number, number] }
const FIELD_FIGHT = { arena: 'field', agent: [26, 1, 22], facing: [20, 1, 14], mob: [32, 1, 30] } as const;

function fightScenario(mob: string, nbt?: string, at: FightPlace = { name: `fight_${mob}`, ...FIELD_FIGHT, agent: [...FIELD_FIGHT.agent], facing: [...FIELD_FIGHT.facing], mob: [...FIELD_FIGHT.mob] }): Scenario {
  let mobId = -1;
  return {
    name: at.name, arena: at.arena, timeoutS: 60, allowDamage: true,
    async setup(c, a) {
      await clearMobs(c, a);
      await c.cmd('time set 18000');
      await c.cmd(`gamemode creative ${c.tester.username}`);
      await place(c, c.agent, v(a, at.agent), v(a, at.facing)); // facing away: the mob turns up behind it
      await setInventory(c, [['iron_sword', 1], ['bread', 8]], 'iron_sword');
      await armour(c, 'iron');
    },
    async run(c, a) {
      mobId = await summon(c, mob, v(a, at.mob), nbt);
      const spawnTick = c.tick();
      let lookTick: number | null = null, deadTick: number | null = null, finished = false;
      const onDead = (e: { id: number }) => { if (e.id === mobId && deadTick === null) deadTick = c.tick(); };
      c.agent.on('entityDead', onDead);
      const onTick = () => {
        const e = c.agent.entities[mobId], me = c.agent.entity;
        if (e && lookTick === null && Math.abs(wrapRad(me.yaw - yawTo(me.position.x, me.position.z, e.position.x, e.position.z))) < (20 * Math.PI) / 180) lookTick = c.tick();
        const gone = !e || deadTick !== null;
        if ((gone && !c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT)) || c.deaths.length) finished = true;
      };
      return {
        onTick,
        done: () => finished,
        evaluate: (samples) => {
          const killed = deadTick !== null;
          const engaged = c.events.find((x) => x.ev.task.slot === COMBAT_SLOT && x.ev.type === 'started');
          // hazards: never in lava, never below the floor (the cliff), whatever the mob does
          const lava = samples.filter((x) => x.inLava).length, minY = Math.min(...samples.map((x) => x.y)) - a.origin.y;
          return {
            pass: killed && c.deaths.length === 0 && c.explosions.length === 0 && c.friendlyHits.length === 0 && lava === 0 && minY > 0.5,
            reason: c.deaths.length ? 'agent_died' : c.explosions.length ? 'exploded' : lava ? 'lava' : minY <= 0.5 ? 'fell' : killed ? 'killed' : 'not_killed',
            extra: {
              lavaTicks: lava, minY: +minY.toFixed(2),
              killS: killed ? +((deadTick! - spawnTick) / 20).toFixed(2) : null, attacks: c.attacks.length, hp: c.agent.health,
              lookTicks: lookTick === null ? null : lookTick - spawnTick, engageTicks: engaged ? engaged.tick - spawnTick : null,
              explosions: c.explosions.length, food: c.agent.food,
            },
          };
        },
        cleanup: () => { c.agent.removeListener('entityDead', onDead); },
      };
    },
  };
}

// ---- tester route driver ------------------------------------------------------------------------

type Leg = { to: Vec3; mode: 'walk' | 'sprint' | 'sprintJump' | 'pause'; ticks?: number };
function driveRoute(tester: Bot, legs: Leg[]) {
  let leg = 0, legTicks = 0;
  return {
    get done() { return leg >= legs.length; },
    get pausing() { return legs[leg]?.mode === 'pause'; },
    tick() {
      const L = legs[leg];
      if (!L) { tester.clearControlStates(); return; }
      legTicks++;
      const p = tester.entity.position;
      if (L.mode === 'pause') { tester.clearControlStates(); if (legTicks >= (L.ticks ?? 40)) { leg++; legTicks = 0; } return; }
      if (Math.hypot(p.x - L.to.x, p.z - L.to.z) < 0.8 || legTicks > 600) { leg++; legTicks = 0; tester.clearControlStates(); return; }
      void tester.look(yawTo(p.x, p.z, L.to.x, L.to.z), 0, true);
      tester.setControlState('forward', true);
      tester.setControlState('sprint', L.mode !== 'walk');
      tester.setControlState('jump', L.mode === 'sprintJump');
    },
  };
}

// ---- scenarios ------------------------------------------------------------------------------------

/**
 * An interruption episode: a reflex task suspended `victim`; did the victim resume afterwards?
 * `reflexEndedAt` is when the last task that held it off ended (one fight can chain into the next).
 */
function episodes(c: Ctx, victimId: string) {
  const out: Array<{ suspendedAt: number; by: string; reflexEndedAt: number | null; resumedAt: number | null }> = [];
  for (const { tick, ev } of c.events) {
    if (ev.type === 'suspended' && ev.task.id === victimId) out.push({ suspendedAt: tick, by: ev.by ?? '?', reflexEndedAt: null, resumedAt: null });
    const cur = out.at(-1);
    if (!cur || cur.resumedAt !== null) continue;
    if (ev.task.id !== victimId && ['done', 'failed', 'cancelled'].includes(ev.type)) cur.reflexEndedAt = tick;
    if (ev.type === 'resumed' && ev.task.id === victimId) cur.resumedAt = tick;
  }
  return out;
}


/** Wait (in agent ticks) until `pred` holds; throws after `ms`. */
async function until(c: Ctx, pred: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await c.agent.waitForTicks(1);
  }
}

/**
 * Lava (A3, A8 mission 8): dropped into the middle of a 1-deep surface pool (3x3, then 5x5) with no
 * task (the 5x5 at its edge cell), the lava reflex gets it out onto the bank within 2 s, alive
 * (seed 15 burned 20 -> 0 in ~2 s, three times, with nothing pulling it out).
 */
const LAVA_SCENARIO: Scenario = {
  name: 'lava_escape', arena: 'field', timeoutS: 90, rebuild: true, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await c.cmd('time set 6000');
    await place(c, c.agent, v(a, [10, 1, 6]), v(a, [10, 1, 20]));
    await setInventory(c, [['cobblestone', 16]]);
  },
  async run(c, a) {
    const cases: Array<Record<string, unknown> & { ok: boolean }> = [];
    let finished = false;
    void (async () => {
      // the middle of a 3x3, then the edge cell of a 5x5 (the near bank, not across). The middle of a
      // 5x5 isn't survivable from 20 hp in vanilla: ~0.8 blocks/s through lava against 4 hp a half-second
      for (const [half, cz, dx] of [[1, 12, 0], [2, 22, 2]] as const) {
        const deaths = c.deaths.length;
        const [x0, y0, z0] = world(a, 10 - half, 0, cz - half), [x1, , z1] = world(a, 10 + half, 0, cz + half);
        await c.cmd(`fill ${x0} ${y0} ${z0} ${x1} ${y0} ${z1} minecraft:lava`);
        await c.cmd(`effect clear ${c.agent.username}`);
        await c.cmd(`effect give ${c.agent.username} minecraft:instant_health 1 5 true`);
        await c.agent.waitForTicks(10);
        const at = v(a, [10 + dx, 0, cz]);
        await c.cmd(`tp ${c.agent.username} ${at.x} ${at.y + 0.2} ${at.z}`);
        const ent = c.agent.entity as typeof c.agent.entity & { isInLava?: boolean };
        await until(c, () => Boolean(ent.isInLava), 3000, 'in lava').catch(() => {});
        const t0 = c.tick();
        const lavaAt = (p: Vec3) => c.agent.blockAt(p)?.name === 'lava';
        const out = () => { const f = c.agent.entity.position.floored(); return !ent.isInLava && !lavaAt(f) && !lavaAt(f.offset(0, -1, 0)); };
        await until(c, () => out() || c.agent.health <= 0, 8000, 'out of lava').catch(() => {});
        const outTicks = c.tick() - t0;
        const hpOut = +c.agent.health.toFixed(1), pos = c.agent.entity.position.floored(), diedInLava = c.deaths.length > deaths;
        await c.agent.waitForTicks(20);
        const lavaAfter = Boolean(ent.isInLava), feet = c.agent.blockAt(c.agent.entity.position.floored())?.name;
        // out of the lava it still burns for 15 s (1 hp a second; nothing but water or fire resistance
        // stops it): recorded, not judged
        await c.agent.waitForTicks(320);
        cases.push({ pool: `${half * 2 + 1}x${half * 2 + 1}`, outTicks, hpOut, outAt: pos.toArray(), lavaAfter, feet, health: +c.agent.health.toFixed(1), food: c.agent.food, diedInLava, diedBurning: !diedInLava && c.deaths.length > deaths, ok: outTicks <= 40 && !diedInLava && hpOut > 0 && !lavaAfter });
        await c.cmd(`fill ${x0} ${y0} ${z0} ${x1} ${y0} ${z1} minecraft:stone`);
        await c.agent.waitForTicks(40);
      }
      finished = true;
    })().catch((e) => { cases.push({ error: (e as Error).message, ok: false }); finished = true; });
    return { onTick: () => {}, done: () => finished, evaluate: () => ({ pass: cases.length === 2 && cases.every((x) => x.ok), reason: cases.map((x) => x.ok ? 'ok' : JSON.stringify(x)).join(','), extra: { cases } }) };
  },
};

const DEATH_SCENARIO: Scenario = {
  // Death and respawn (A3): killed by a mob while following (respawn in sight of the player),
  // killed on an errand, killed twice on one errand, and killed with the respawn point out of the
  // player's sight. Each time: respawn, one chat line, and resume or abandon as a player would.
  name: 'death_respawn', arena: 'field', timeoutS: 150, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await ensureArenas(c.cmd, ['blocked']);
    await c.cmd('time set 6000');
    await c.cmd(`gamemode creative ${c.tester.username}`);
    await place(c, c.agent, v(a, [6, 1, 8]), v(a, [50, 1, 12]));
    await place(c, c.tester, v(a, [10, 1, 12]), v(a, [50, 1, 12]));
    await setInventory(c, [['iron_sword', 1], ['bread', 4]], 'iron_sword');
  },
  async run(c, a) {
    const resp: RespawnEvent[] = [];
    const onResp = (e: RespawnEvent) => resp.push(e);
    c.rt.on('respawned', onResp);
    const cases: Array<Record<string, unknown> & { ok: boolean }> = [];
    const live = (id: string) => Boolean(c.rt.arbiter.find((t) => t.id === id));
    const distTester = () => c.agent.entity.position.distanceTo(c.tester.entity.position);
    const die = async (spawn: Vec3, byMob: boolean) => {
      await c.cmd(`spawnpoint ${c.agent.username} ${Math.floor(spawn.x)} ${Math.floor(spawn.y)} ${Math.floor(spawn.z)}`);
      const n = resp.length;
      if (byMob) {
        await summon(c, 'zombie', c.agent.entity.position.offset(3, 0, 0).floored().offset(0.5, 0, 0.5), '{PersistenceRequired:1b,NoAI:1b,Tags:["killer"]}');
        await c.cmd(`damage ${c.agent.username} 1000 minecraft:mob_attack by @e[tag=killer,limit=1]`);
        await c.cmd('kill @e[tag=killer]');
      } else await c.cmd(`kill ${c.agent.username}`);
      await until(c, () => resp.length > n, 10_000, 'respawn');
      return resp.at(-1)!;
    };
    let finished = false;
    void (async () => {
      const P = (x: number, z: number) => v(a, [x, 1, z]);
      // 1. following; killed by a zombie; respawn ~40 blocks away, in sight: resume, catch up
      let t = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
      await c.agent.waitForTicks(20);
      let e = await die(P(44, 44), true);
      let t0 = c.tick();
      await until(c, () => distTester() <= 6, 20_000, 'catch-up').catch(() => {});
      cases.push({ case: 'follow_seen', cause: e.cause, line: respawnLine(e), resumed: e.resumed.some((r) => r.id === t.id), catchUpTicks: c.tick() - t0, ok: e.cause === 'zombie' && e.resumed.some((r) => r.id === t.id) && distTester() <= 6 && live(t.id) });
      // 2. an errand; killed half-way; respawn at a corner: resume and arrive
      c.rt.stop('case', false);
      const goal = P(58, 58);
      t = c.rt.arbiter.submit({ kind: 'at', pos: [goal.x, goal.y, goal.z], range: 1.4 }, { slot: 'directive' })!;
      await c.agent.waitForTicks(40);
      e = await die(P(4, 58), false);
      t0 = c.tick();
      const doneEv = () => c.events.some((x) => x.ev.task.id === t.id && x.ev.type === 'done');
      await until(c, doneEv, 25_000, 'arrival').catch(() => {});
      cases.push({ case: 'errand', cause: e.cause, line: respawnLine(e), resumed: e.resumed.some((r) => r.id === t.id), arriveTicks: c.tick() - t0, ok: e.resumed.some((r) => r.id === t.id) && doneEv() });
      // 3. an errand that kills us twice: given up after the second death
      c.rt.stop('case', false);
      const goal2 = P(58, 6);
      t = c.rt.arbiter.submit({ kind: 'at', pos: [goal2.x, goal2.y, goal2.z], range: 1.4 }, { slot: 'directive' })!;
      await c.agent.waitForTicks(30);
      const e1 = await die(P(6, 30), false);
      await c.agent.waitForTicks(30);
      e = await die(P(6, 30), false);
      await c.agent.waitForTicks(5);
      cases.push({ case: 'errand_twice', line: respawnLine(e), firstResumed: e1.resumed.some((r) => r.id === t.id), abandoned: e.abandoned.map((x) => x.reason), ok: e1.resumed.some((r) => r.id === t.id) && e.abandoned.some((x) => x.task.id === t.id && x.reason === 'died_again') && c.rt.arbiter.tasks().length === 0 });
      // 4. following; respawn point ~600 blocks away (out of sight): abandon and ask for coords
      await place(c, c.agent, P(6, 8), P(10, 12));
      t = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
      await c.agent.waitForTicks(20);
      const far = ARENAS.blocked!;
      e = await die(v(far, far.start), false);
      await c.agent.waitForTicks(5);
      cases.push({ case: 'follow_unseen', line: respawnLine(e), abandoned: e.abandoned.map((x) => x.reason), ok: e.abandoned.some((x) => x.task.id === t.id && x.reason === 'cant_see_player') && c.rt.arbiter.tasks().length === 0 && /coords/.test(respawnLine(e)) });
      finished = true;
    })().catch((err) => { cases.push({ case: 'error', error: (err as Error).message, ok: false }); finished = true; });
    return {
      done: () => finished,
      evaluate: () => ({ pass: cases.length === 4 && cases.every((x) => x.ok), reason: cases.every((x) => x.ok) ? 'checked' : `failed: ${cases.filter((x) => !x.ok).map((x) => x.case).join(',')}`, extra: { deaths: c.deaths.length, cases } }),
      cleanup: () => {
        c.rt.removeListener('respawned', onResp);
        const s0 = v(a, a.start);
        void c.cmd(`spawnpoint ${c.agent.username} ${Math.floor(s0.x)} ${Math.floor(s0.y)} ${Math.floor(s0.z)}`);
      },
    };
  },
};

// wall x1..x2 at z, zombie behind it at zz (one each side of the agent's path at z = 20)
const AMBUSH_WALLS: Array<[number, number, number, number]> = [[16, 28, 24, 26], [40, 52, 16, 14]];
const AMBUSH_SCENARIO: Scenario = {
  // Reflex latency (A3): on an errand at night, the agent is hit by a zombie it can't see (behind
  // a 3-high wall, more than 4 blocks off), twice. Measured from the hurt packet to the combat
  // task starting (decision) and to the camera turning toward the attacker (action), wall clock.
  // Then it goes round the wall, kills it and carries on to the goal.
  name: 'ambush', arena: 'field', timeoutS: 90, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await c.cmd('time set 18000');
    await c.cmd(`gamemode creative ${c.tester.username}`);
    for (const [x1, x2, z] of AMBUSH_WALLS) { const [ax, ay, az] = world(a, x1, 1, z), [bx, by, bz] = world(a, x2, 3, z); await c.cmd(`fill ${ax} ${ay} ${az} ${bx} ${by} ${bz} minecraft:stone`); }
    await place(c, c.agent, v(a, [4, 1, 20]), v(a, [60, 1, 20]));
    await setInventory(c, [['iron_sword', 1]], 'iron_sword');
    await armour(c, 'iron');
  },
  async run(c, a) {
    const ids: number[] = [];
    for (const [k, [x1, x2, , zz]] of AMBUSH_WALLS.entries()) ids.push(await summon(c, 'zombie', v(a, [(x1 + x2) / 2, 1, zz]), `{PersistenceRequired:1b,NoAI:1b,Tags:["amb${k}"]}`));
    const goal = v(a, [60, 1, 20]);
    const task = c.rt.arbiter.submit({ kind: 'at', pos: [goal.x, goal.y, goal.z], range: 1.4 }, { slot: 'directive' })!;
    const amb = ids.map(() => ({ hitAt: 0, hitTick: 0, err0: 0, engagedBeforeHit: false, decideMs: null as number | null, turnMs: null as number | null, turnTicks: null as number | null }));
    const dead = new Set<number>();
    let next = 0, hitting = false;
    const yawErr = (id: number) => { const e = c.agent.entities[id], me = c.agent.entity; return e ? Math.abs(wrapRad(me.yaw - yawTo(me.position.x, me.position.z, e.position.x, e.position.z))) : 0; };
    const combatFor = (id: number) => c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT && 'entityId' in t.goal && t.goal.entityId === id);
    const onHurt = (e: { id: number }, src?: { id: number }) => {
      const k = src ? ids.indexOf(src.id) : -1;
      if (e === c.agent.entity && k >= 0 && !amb[k]!.hitAt) { amb[k]!.hitAt = performance.now(); amb[k]!.hitTick = c.tick(); amb[k]!.err0 = yawErr(src!.id); }
    };
    const onTask = (ev: TaskEvent) => {
      if (ev.type !== 'started' || ev.task.slot !== COMBAT_SLOT || !('entityId' in ev.task.goal)) return;
      const k = ids.indexOf(ev.task.goal.entityId);
      if (k >= 0 && amb[k]!.hitAt && amb[k]!.decideMs === null) amb[k]!.decideMs = +(performance.now() - amb[k]!.hitAt).toFixed(1);
    };
    const onDead = (e: { id: number }) => { if (ids.includes(e.id)) dead.add(e.id); };
    c.agent.on('entityHurt', onHurt as never);
    c.rt.arbiter.on('task', onTask);
    c.agent.on('entityDead', onDead);
    const onTick = () => {
      for (let k = 0; k < ids.length; k++) {
        const m = amb[k]!;
        if (m.hitAt && m.turnMs === null && m.err0 - yawErr(ids[k]!) > (5 * Math.PI) / 180) { m.turnMs = +(performance.now() - m.hitAt).toFixed(1); m.turnTicks = c.tick() - m.hitTick; }
      }
      if (hitting || next >= ids.length) return;
      const x = c.agent.entity.position.x - a.origin.x;
      const fighting = Boolean(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT));
      if (x < AMBUSH_WALLS[next]![0] + 2 || fighting || (next > 0 && !dead.has(ids[next - 1]!))) return;
      amb[next]!.engagedBeforeHit = Boolean(combatFor(ids[next]!));
      hitting = true;
      void c.cmd(`damage ${c.agent.username} 1 minecraft:mob_attack by @e[tag=amb${next},limit=1]`).finally(() => { hitting = false; next++; });
    };
    const ended = () => c.events.find((x) => x.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(x.ev.type))?.ev.type ?? null;
    return {
      onTick,
      done: () => (ended() !== null && next >= ids.length && !c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT)) || c.deaths.length > 0,
      evaluate: () => {
        const ok = amb.every((m) => !m.engagedBeforeHit && m.decideMs !== null && m.decideMs <= 150 && m.turnMs !== null);
        return {
          pass: ok && dead.size === ids.length && ended() === 'done' && c.deaths.length === 0,
          reason: !ok ? 'slow_or_no_response' : dead.size < ids.length ? 'not_killed' : ended() ?? 'not_arrived',
          extra: { ambushes: amb.map(({ decideMs, turnMs, turnTicks, engagedBeforeHit }) => ({ decideMs, turnMs, turnTicks, engagedBeforeHit })), killed: dead.size, goal: ended(), hp: c.agent.health },
        };
      },
      cleanup: () => {
        c.agent.removeListener('entityHurt', onHurt as never); c.rt.arbiter.removeListener('task', onTask); c.agent.removeListener('entityDead', onDead);
        for (const [x1, x2, z] of AMBUSH_WALLS) { const [ax, ay, az] = world(a, x1, 1, z), [bx, by, bz] = world(a, x2, 3, z); void c.cmd(`fill ${ax} ${ay} ${az} ${bx} ${by} ${bz} minecraft:air`); }
      },
    };
  },
};

const BOW = '{PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:bow",count:1}}}';
const NIGHT_FOLLOW: Scenario = {
  // The S1 slice end to end: following the tester (creative, so mobs go for the agent) round the
  // field at night. Three mobs at once (zombie, skeleton, spider from different sides), then hunger,
  // then a creeper and a zombie together. Pass: alive, every mob dead, no explosion, no hit on the
  // tester, ate, sword back in hand, still following and close at the end.
  name: 'night_follow', arena: 'field', timeoutS: 150, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await c.cmd('time set 18000');
    await c.cmd(`gamemode creative ${c.tester.username}`);
    await place(c, c.agent, v(a, [6, 1, 4]), v(a, [4, 1, 10]));
    await place(c, c.tester, v(a, [4, 1, 10]), v(a, [40, 1, 10]));
    await setInventory(c, [['iron_sword', 1], ['bread', 8]], 'iron_sword');
    await armour(c, 'iron');
  },
  async run(c, a) {
    const P = (x: number, z: number) => v(a, [x, 1, z]);
    const route = driveRoute(c.tester, [
      { to: P(40, 10), mode: 'walk' }, { to: P(40, 10), mode: 'pause', ticks: 60 },
      { to: P(50, 45), mode: 'walk' }, { to: P(50, 45), mode: 'pause', ticks: 80 },
      { to: P(12, 50), mode: 'sprint' }, { to: P(12, 50), mode: 'pause', ticks: 60 },
      { to: P(12, 12), mode: 'walk' }, { to: P(12, 12), mode: 'pause', ticks: 100 },
    ]);
    const follow = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
    // waves: offsets (from the agent, towards the field's middle and sides), spawned together
    const waves: Array<Array<[string, string | undefined, number]>> = [
      [['zombie', undefined, 0], ['skeleton', BOW, 70], ['spider', undefined, -70]],
      [['creeper', undefined, 30], ['zombie', undefined, -30]],
    ];
    const ids: number[] = [], dead = new Set<number>();
    let wave = 0, spawning = false, lastFightEnd = 0, drained = false, draining = false;
    const dists: number[] = [];
    const onDead = (e: { id: number }) => { if (ids.includes(e.id)) dead.add(e.id); };
    c.agent.on('entityDead', onDead);
    const fighting = () => Boolean(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT));
    const eating = () => Boolean(c.rt.arbiter.find((t) => t.slot === 'reflex:eat'));
    const onTick = () => {
      route.tick();
      dists.push(c.agent.entity.position.distanceTo(c.tester.entity.position));
      if (fighting() || ids.some((id) => !dead.has(id) && c.agent.entities[id])) { lastFightEnd = c.tick(); return; }
      if (spawning || draining || c.tick() - lastFightEnd < 80 || c.tick() < 40) return;
      if (wave === 1 && !drained) {
        drained = true; draining = true;
        void drainFood(c, 12).catch((e) => console.log(`drain: ${(e as Error).message}`)).finally(() => { draining = false; lastFightEnd = c.tick(); });
        return;
      }
      if (wave >= waves.length || eating()) return;
      const me = c.agent.entity.position, mid = P(32, 32);
      const base = Math.atan2(mid.z - me.z, mid.x - me.x);
      const w = waves[wave++]!;
      spawning = true;
      void (async () => {
        for (const [mob, nbt, deg] of w) {
          const ang = base + (deg * Math.PI) / 180;
          const x = Math.min(60, Math.max(3, me.x - a.origin.x + Math.cos(ang) * 8)), z = Math.min(60, Math.max(3, me.z - a.origin.z + Math.sin(ang) * 8));
          ids.push(await summon(c, mob, v(a, [Math.floor(x), 1, Math.floor(z)]), nbt));
        }
      })().catch((e) => console.log(`summon: ${(e as Error).message}`)).finally(() => { spawning = false; });
    };
    const total = waves.flat().length;
    return {
      onTick,
      done: () => (route.done && wave >= waves.length && !spawning && dead.size === ids.length && !fighting() && !eating() && !draining) || c.deaths.length > 0,
      evaluate: () => {
        const eps = episodes(c, follow.id);
        const resumedOk = eps.filter((e) => e.resumedAt !== null && e.resumedAt - (e.reflexEndedAt ?? Infinity) <= 2).length;
        const meals = c.events.filter((e) => e.ev.task.slot === 'reflex:eat' && e.ev.type === 'done').length;
        const followAlive = Boolean(c.rt.arbiter.find((t) => t.id === follow.id));
        const end = dists.at(-1) ?? 99;
        const hand = c.agent.heldItem?.name ?? null;
        // behaviours fighting over the target (a new combat task every tick or two) is a failure
        const starts = c.events.filter((x) => x.ev.type === 'started' && x.ev.task.slot === COMBAT_SLOT).map((x) => x.tick);
        const minSwitchTicks = starts.length > 1 ? Math.min(...starts.slice(1).map((t, i) => t - starts[i]!)) : null;
        const flipFlop = minSwitchTicks !== null && minSwitchTicks < 3;
        const pass = !flipFlop && c.deaths.length === 0 && ids.length === total && dead.size === total && c.explosions.length === 0 && c.friendlyHits.length === 0 && meals >= 1 && hand === 'iron_sword' && followAlive && end < 5 && resumedOk === eps.length;
        return {
          pass,
          reason: c.deaths.length ? 'agent_died' : c.explosions.length ? 'exploded' : flipFlop ? 'target_flip_flop' : dead.size < total ? 'not_killed' : !followAlive ? 'follow_ended' : resumedOk < eps.length ? 'not_resumed' : meals < 1 ? 'no_meal' : pass ? 'night_survived' : 'not_close',
          extra: { mobs: ids.length, killed: dead.size, targetSwitches: starts.length, minSwitchTicks, episodes: eps.length, resumedOk, meals, hand, hp: c.agent.health, food: c.agent.food, endDist: +end.toFixed(2), friendlyHits: c.friendlyHits.length, explosions: c.explosions.length, attacks: c.attacks.length },
        };
      },
      cleanup: () => { c.agent.removeListener('entityDead', onDead); c.tester.clearControlStates(); },
    };
  },
};

/**
 * Bodyguard vs companion (A5 roles): the tester (survival, resistance IV + regeneration, so hits
 * register but don't hurt) stands 10 blocks from the agent; a zombie appears 8 blocks beyond the
 * tester and goes for it. A bodyguard guards the tester and should meet the zombie before it lands
 * hits; a companion only fights what comes within its own engage range. Same setup for both, so
 * the numbers compare. Pass: zombie dead, agent alive, no friendly hits, and as bodyguard at most
 * one zombie hit on the tester.
 */
function guardScenario(role: 'bodyguard' | 'companion'): Scenario {
  let zombie = -1;
  return {
    name: `guard_${role}`, arena: 'field', timeoutS: 60, allowDamage: true,
    async setup(c, a) {
      await clearMobs(c, a);
      await c.cmd('time set 18000');
      await place(c, c.tester, v(a, [32, 1, 30]), v(a, [32, 1, 40]));
      await c.cmd(`effect give ${c.tester.username} minecraft:resistance 120 3 true`);
      await c.cmd(`effect give ${c.tester.username} minecraft:regeneration 120 2 true`);
      await place(c, c.agent, v(a, [32, 1, 20]), v(a, [32, 1, 10])); // facing away from both
      await setInventory(c, [['iron_sword', 1]], 'iron_sword');
      await armour(c, 'iron');
      c.rt.guard(role === 'bodyguard' ? c.tester.username : null);
    },
    async run(c, a) {
      zombie = await summon(c, 'zombie', v(a, [32, 1, 38]));
      const spawnTick = c.tick();
      let dead = false, minDist = Infinity;
      const zombieHits: number[] = [];
      const onDead = (e: { id: number }) => { if (e.id === zombie) dead = true; };
      const onHurt = (e: { id: number }, src?: { id: number }) => { if (e === c.tester.entity && src?.id !== c.agent.entity?.id) zombieHits.push(c.tick()); };
      c.agent.on('entityDead', onDead);
      c.tester.on('entityHurt', onHurt);
      const onTick = () => {
        const z = c.agent.entities[zombie];
        if (z && !dead) minDist = Math.min(minDist, z.position.distanceTo(c.tester.entity.position));
      };
      return {
        onTick,
        done: () => (dead && !c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT)) || c.deaths.length > 0,
        evaluate: () => {
          const engaged = c.events.find((x) => x.ev.task.slot === COMBAT_SLOT && x.ev.type === 'started');
          const ok = dead && c.deaths.length === 0 && c.friendlyHits.length === 0;
          return {
            pass: ok && (role === 'companion' || zombieHits.length <= 1),
            reason: c.deaths.length ? 'agent_died' : c.friendlyHits.length ? 'hit_teammate' : !dead ? 'not_killed' : role === 'bodyguard' && zombieHits.length > 1 ? 'ward_hit' : 'killed',
            extra: {
              engageTicks: engaged ? engaged.tick - spawnTick : null, zombieHitsOnTester: zombieHits.length,
              zombieMinDistToTester: +minDist.toFixed(2), friendlyHits: c.friendlyHits.length, attacks: c.attacks.length, hp: c.agent.health,
            },
          };
        },
        cleanup: () => { c.agent.removeListener('entityDead', onDead); c.tester.removeListener('entityHurt', onHurt); c.rt.guard(null); },
      };
    },
  };
}

/**
 * "Protect me" on a trip (A7): the agent is a bodyguard (guards the tester, follows at 2, as the
 * `set_role` tool sets it up) while the tester (survival, resistance + regeneration) walks an L of
 * about 55 blocks across the field at night. Three zombies turn up 8 blocks from the tester, one
 * at a time once the agent is escorting again: from the side, from behind, and from the other side
 * on the second leg. Measured: the distance kept while escorting (no fight, and back within 5
 * blocks after the last one), the ticks from each zombie appearing to the agent's fight against it, and the
 * escort resuming (the follow task resumed, and back within 5 blocks) after each fight.
 * Pass: all three dead, agent alive, no hit on the tester from the agent, >= 95% of escort ticks
 * 1.5-5 blocks from the tester (2 is the follow distance; 0.5 for bodies converging on a walker),
 * every engage within 20 ticks (1 s), every fight followed by the resumed follow and back within
 * 5 blocks inside 10 s.
 */
const PROTECT_TRIP: Scenario = {
  name: 'protect_trip', arena: 'field', timeoutS: 120, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await c.cmd('time set 18000');
    await c.cmd(`effect give ${c.tester.username} minecraft:resistance 150 3 true`);
    await c.cmd(`effect give ${c.tester.username} minecraft:regeneration 150 2 true`);
    await place(c, c.tester, v(a, [8, 1, 14]), v(a, [48, 1, 14]));
    await place(c, c.agent, v(a, [6, 1, 12]), v(a, [8, 1, 14]));
    await setInventory(c, [['iron_sword', 1]], 'iron_sword');
    await armour(c, 'iron');
    c.rt.guard(c.tester.username);
  },
  async run(c, a) {
    const P = (x: number, z: number) => v(a, [x, 1, z]);
    const route = driveRoute(c.tester, [
      { to: P(8, 14), mode: 'pause', ticks: 40 },
      { to: P(48, 14), mode: 'walk' }, { to: P(48, 14), mode: 'pause', ticks: 20 },
      { to: P(48, 40), mode: 'walk' }, { to: P(48, 40), mode: 'pause', ticks: 60 },
    ]);
    const follow = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 2 }, { slot: 'directive' })!;
    // where each zombie appears, relative to the tester: [along its heading, to its left] in blocks, and the leg it waits for
    const plan: Array<{ along: number; left: number; minLeg: 'east' | 'south' }> = [
      { along: 0, left: 8, minLeg: 'east' }, { along: -8, left: 0, minLeg: 'east' }, { along: 2, left: -8, minLeg: 'south' },
    ];
    const mobs: Array<{ id: number; spawnTick: number; engageTick: number | null; endTick: number | null; backTick: number | null }> = [];
    const dead = new Set<number>();
    const escort: number[] = [], all: number[] = [];
    let spawning = false, escortSince: number | null = null, testerHits = 0;
    const timeline: number[] = [];
    const onDead = (e: { id: number }) => { if (mobs.some((m) => m.id === e.id)) dead.add(e.id); };
    const onHurt = (e: { id: number }, src?: { id: number }) => { if (e === c.tester.entity && src?.id !== c.agent.entity?.id) testerHits++; };
    c.agent.on('entityDead', onDead);
    c.tester.on('entityHurt', onHurt);
    const fighting = () => Boolean(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT));
    const onTick = () => {
      route.tick();
      const t = c.tick(), d = c.agent.entity.position.distanceTo(c.tester.entity.position);
      all.push(d);
      for (const m of mobs) {
        if (m.engageTick === null) {
          const ev = c.events.find((x) => x.ev.type === 'started' && x.ev.task.slot === COMBAT_SLOT && (x.ev.task.goal as { entityId?: number }).entityId === m.id);
          if (ev) m.engageTick = ev.tick;
        }
        if (m.endTick === null && dead.has(m.id) && !fighting()) m.endTick = t;
        if (m.endTick !== null && m.backTick === null && d <= 5) m.backTick = t;
      }
      if (t % 20 === 0) timeline.push(+d.toFixed(1));
      // escorting: no fight, and back with the tester after the last one
      if (fighting() || mobs.some((m) => !dead.has(m.id) || m.backTick === null)) { escortSince = null; return; }
      if (t > 60) { escortSince ??= t; escort.push(d); }
      if (spawning || mobs.length >= plan.length || escortSince === null || t - escortSince < 60) return;
      const tp = c.tester.entity.position, rel = (x: number) => x - a.origin.x;
      const leg = rel(tp.x) > 46.5 ? 'south' : 'east';
      const next = plan[mobs.length]!;
      if (next.minLeg === 'south' ? leg !== 'south' || tp.z - a.origin.z < 20 : rel(tp.x) < 16 + mobs.length * 10) return;
      // heading east is +x (left is -z); heading south is +z (left is +x)
      const [hx, hz] = leg === 'east' ? [1, 0] : [0, 1], [lx, lz] = leg === 'east' ? [0, -1] : [1, 0];
      const x = tp.x - a.origin.x + hx * next.along + lx * next.left, z = tp.z - a.origin.z + hz * next.along + lz * next.left;
      spawning = true;
      void summon(c, 'zombie', v(a, [Math.floor(Math.min(61, Math.max(2, x))), 1, Math.floor(Math.min(61, Math.max(2, z)))]))
        .then((id) => { mobs.push({ id, spawnTick: c.tick(), engageTick: null, endTick: null, backTick: null }); })
        .catch((e) => console.log(`summon: ${(e as Error).message}`)).finally(() => { spawning = false; });
    };
    return {
      onTick,
      done: () => (route.done && mobs.length === plan.length && dead.size === plan.length && !fighting() && mobs.every((m) => m.backTick !== null)) || c.deaths.length > 0,
      evaluate: () => {
        const eps = episodes(c, follow.id);
        const resumedOk = eps.filter((e) => e.resumedAt !== null && e.resumedAt - (e.reflexEndedAt ?? Infinity) <= 2).length;
        const inBand = escort.filter((d) => d >= 1.5 && d <= 5).length / Math.max(1, escort.length);
        const sorted = [...escort].sort((x, y) => x - y), q = (p: number) => +(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 99).toFixed(2);
        const engage = mobs.map((m) => (m.engageTick === null ? null : m.engageTick - m.spawnTick));
        const backS = mobs.map((m) => (m.backTick === null || m.endTick === null ? null : +((m.backTick - m.endTick) / 20).toFixed(2)));
        const fightS = mobs.map((m) => (m.endTick === null ? null : +((m.endTick - m.spawnTick) / 20).toFixed(2)));
        const followAlive = Boolean(c.rt.arbiter.find((t) => t.id === follow.id));
        const killed = mobs.length === plan.length && dead.size === plan.length;
        const quick = engage.every((e) => e !== null && e <= 20), back = backS.every((b) => b !== null && b <= 10);
        const pass = killed && c.deaths.length === 0 && c.friendlyHits.length === 0 && inBand >= 0.95 && quick && back && followAlive && resumedOk === eps.length;
        return {
          pass,
          reason: c.deaths.length ? 'agent_died' : c.friendlyHits.length ? 'hit_teammate' : !killed ? 'not_killed' : !quick ? 'slow_engage' : !followAlive ? 'follow_ended' : resumedOk < eps.length ? 'not_resumed' : !back ? 'not_back' : inBand < 0.95 ? 'out_of_band' : 'escorted',
          extra: {
            engageTicks: engage, fightS, backS, inBand: +inBand.toFixed(3), escortTicks: escort.length,
            distMin: q(0), distP50: q(0.5), distP95: q(0.95), distMax: q(1), episodes: eps.length, resumedOk,
            zombieHitsOnTester: testerHits, friendlyHits: c.friendlyHits.length, attacks: c.attacks.length, hp: c.agent.health, timeline,
          },
        };
      },
      cleanup: () => { c.agent.removeListener('entityDead', onDead); c.tester.removeListener('entityHurt', onHurt); c.tester.clearControlStates(); c.rt.guard(null); },
    };
  },
};

/**
 * "Let's mine" (A7): in the quarry, a survival tester with a stone pickaxe tunnels east into solid
 * stone along z = 10 at a player's pace (a 1x2 tunnel, 22 cells, a second and a half's look round
 * after each). The agent starts beside it with 5 oak logs and a stone sword, no pickaxe, and is
 * given `mine_with` (what "let's mine" becomes). Once it is 6 cells into its own tunnel, a zombie
 * turns up at the mouth of that tunnel behind it. Measured: the pickaxe it made, the cells of its
 * own tunnel (the lane z = 13 or 7), blocks it broke or placed in or beside the tester's tunnel
 * (z 9-11 inside the rock; bar 0) and ticks it stood in the tester's tunnel ahead of the tester (bar 0), the
 * ore it took, the fight, and how long after it it was digging its lane again.
 * Pass: a pickaxe made, >= 15 lane cells, 0 in the tester's way, the zombie dead and the agent alive,
 * the co-mining task resumed after the fight and digging its lane again within 10 s.
 */
const CO_MINE: Scenario = {
  name: 'co_mine', arena: 'quarry', timeoutS: 170, rebuild: true, allowDamage: true,
  async setup(c, a) {
    await clearMobs(c, a);
    await c.cmd(`effect give ${c.tester.username} minecraft:resistance 200 3 true`);
    await c.cmd(`give ${c.tester.username} minecraft:stone_pickaxe 1`);
    await place(c, c.tester, v(a, [12, 1, 10]), v(a, [20, 1, 10]));
    await place(c, c.agent, v(a, [9, 1, 13]), v(a, [12, 1, 10]));
    await setInventory(c, [['oak_log', 5], ['stone_sword', 1]]);
    const pick = c.tester.inventory.items().find((i) => i.name === 'stone_pickaxe');
    if (pick) await c.tester.equip(pick, 'hand');
  },
  async run(c, a) {
    const B = (x: number, y: number, z: number) => new Vec3(...world(a, x, y, z));
    const rx = (x: number) => x - a.origin.x, rz = (z: number) => z - a.origin.z;
    const FACE = 14, END = 35, TZ = 10;
    let testerDone = false, testerCells = 0, stopTester = false;
    // the tester: dig the next cell (head, then feet), step into it, look round, repeat
    void (async () => {
      const t = c.tester;
      for (let x = FACE; x <= END && !stopTester; x++) {
        for (const y of [2, 1]) {
          const b = t.blockAt(B(x, y, TZ));
          if (b && b.boundingBox === 'block') await t.dig(b, true).catch(() => {});
        }
        const to = v(a, [x, 1, TZ]);
        for (let i = 0; i < 60 && Math.abs(t.entity.position.x - to.x) > 0.25 && !stopTester; i++) {
          await t.look(yawTo(t.entity.position.x, t.entity.position.z, to.x, to.z), 0, true);
          t.setControlState('forward', true);
          await t.waitForTicks(1);
        }
        t.clearControlStates();
        testerCells = x - FACE + 1;
        await t.waitForTicks(30);
      }
      testerDone = true;
    })();
    const task = c.rt.arbiter.submit({ kind: 'mine_with', player: c.tester.username }, { slot: 'directive' })!;
    let mobId = -1, spawnTick = -1, fightEnd: number | null = null, backTick: number | null = null, spawning = false, dead = false, inFront = 0;
    const laneZ = (z: number) => z === 13 || z === 7;
    const mined = () => c.work.filter((w) => w.kind === 'mined') as Array<Extract<WorkLog, { kind: 'mined' }> & { at: number }>;
    const inRock = (p: number[]) => rx(p[0]!) >= FACE;
    const laneCells = () => new Set(mined().filter((w) => inRock(w.pos) && laneZ(rz(w.pos[2]!)) && rx(w.pos[0]!) <= 43).map((w) => rx(w.pos[0]!))).size;
    const onDead = (e: { id: number }) => { if (e.id === mobId) dead = true; };
    c.agent.on('entityDead', onDead);
    const fighting = () => Boolean(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT));
    const onTick = () => {
      const me = c.agent.entity.position, tp = c.tester.entity.position;
      const cx = Math.floor(rx(me.x)), cz = Math.floor(rz(me.z));
      if (cx >= FACE && cz >= 9 && cz <= 11 && me.x > tp.x + 0.5) inFront++;
      const lane = mined().filter((w) => inRock(w.pos) && laneZ(rz(w.pos[2]!)));
      if (mobId < 0 && !spawning && laneCells() >= 6) {
        const z = rz(lane[0]!.pos[2]!);
        spawning = true;
        void summon(c, 'zombie', v(a, [FACE + 1, 1, z])).then((id) => { mobId = id; spawnTick = c.tick(); }).catch((e) => console.log(`summon: ${(e as Error).message}`)).finally(() => { spawning = false; });
      }
      if (mobId >= 0 && dead && fightEnd === null && !fighting()) fightEnd = c.tick();
      if (fightEnd !== null && backTick === null && lane.some((w) => w.at > fightEnd!)) backTick = c.tick();
    };
    return {
      onTick,
      done: () => c.deaths.length > 0 || Boolean(c.events.find((e) => e.ev.task.id === task.id && ['failed', 'cancelled'].includes(e.ev.type)))
        || (testerDone && backTick !== null && laneCells() >= Math.min(20, testerCells - 2)),
      evaluate: () => {
        const all = mined();
        const intrusions = all.filter((w) => inRock(w.pos) && rz(w.pos[2]!) >= 9 && rz(w.pos[2]!) <= 11).map((w) => [rx(w.pos[0]!), w.pos[1]! - a.origin.y, rz(w.pos[2]!), w.block]);
        const placedIn = c.work.filter((w) => w.kind === 'placed' && inRock(w.pos) && rz(w.pos[2]) >= 9 && rz(w.pos[2]) <= 11).length;
        const ores = all.filter((w) => w.block.endsWith('_ore')).map((w) => w.block);
        const crafted = c.work.filter((w) => w.kind === 'crafted').map((w) => (w as { item: string }).item);
        const hasPick = c.agent.inventory.items().some((i) => i.name.endsWith('_pickaxe'));
        const eps = episodes(c, task.id);
        const resumed = eps.length > 0 && eps.every((e) => e.resumedAt !== null);
        const backS = backTick !== null && fightEnd !== null ? +((backTick - fightEnd) / 20).toFixed(2) : null;
        const end = c.events.find((e) => e.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.ev.type));
        const lanes = laneCells();
        const pass = hasPick && crafted.some((i) => i.endsWith('_pickaxe')) && lanes >= 15 && intrusions.length === 0 && placedIn === 0 && inFront === 0
          && dead && c.deaths.length === 0 && resumed && backS !== null && backS <= 10 && !end;
        return {
          pass,
          reason: c.deaths.length ? 'agent_died' : end ? `task_${end.ev.type}:${end.ev.task.reason ?? ''}` : !hasPick ? 'no_pickaxe' : intrusions.length || placedIn || inFront ? 'in_their_way' : !dead ? 'zombie_alive' : !resumed ? 'not_resumed' : backS === null || backS > 10 ? 'not_back' : lanes < 15 ? 'short_lane' : 'mined_together',
          extra: {
            crafted, laneCells: lanes, testerCells, intrusions, placedIn, inFrontTicks: inFront, ores, minedTotal: all.length,
            zombieSpawnTick: spawnTick, fightEndTick: fightEnd, backS, episodes: eps.length, resumed, hp: c.agent.health,
            lanes: c.work.filter((w) => w.kind === 'explore').map((w) => (w as { stop: string }).stop),
            agentEnd: [+rx(c.agent.entity.position.x).toFixed(1), +rz(c.agent.entity.position.z).toFixed(1)], testerEnd: [+rx(c.tester.entity.position.x).toFixed(1), +rz(c.tester.entity.position.z).toFixed(1)],
          },
        };
      },
      cleanup: () => { stopTester = true; c.agent.removeListener('entityDead', onDead); c.tester.clearControlStates(); },
    };
  },
};

/**
 * Gathering from an empty inventory in the grove (S3, A6): submit a `have` goal and let the
 * planner and gather skill do the rest. Pass: the goal is met in time, every block broken was one
 * the plan needed (no stray digging), and no x-ray: every buried ore it mined had a neighbour it
 * had already dug out (a tunnel opened it to view), since those have no open face otherwise.
 */
/**
 * A player's builds in the grove (A6 "Never breaks player-built blocks as a side effect of a task"):
 * a log cabin of the oak it gathers (log walls, a plank roof, a door and a window) between the start
 * and the trees, a cobblestone wall and a torch on the stone mound's west face, built by command; and
 * a pillar of three oak logs the tester places while the agent watches (only seeing it placed
 * tells those logs from a tree's). Returns every build block, to be read back after the run.
 */
async function buildPlayerStructures(c: Ctx, a: Arena): Promise<Array<{ pos: [number, number, number]; block: string }>> {
  const at = (x: number, y: number, z: number) => world(a, x, y, z).join(' ');
  const fill = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, b: string) => c.cmd(`fill ${at(x0, y0, z0)} ${at(x1, y1, z1)} minecraft:${b}`);
  await fill(5, 1, 20, 8, 3, 20, 'oak_log[axis=x]'); await fill(5, 1, 23, 8, 3, 23, 'oak_log[axis=x]');
  await fill(5, 1, 21, 5, 3, 22, 'oak_log[axis=z]'); await fill(8, 1, 21, 8, 3, 22, 'oak_log[axis=z]');
  for (const [x, z] of [[5, 20], [8, 20], [5, 23], [8, 23]]) await fill(x!, 1, z!, x!, 3, z!, 'oak_log');
  await fill(5, 4, 20, 8, 4, 23, 'oak_planks');
  await c.cmd(`setblock ${at(8, 1, 21)} minecraft:oak_door[facing=east,half=lower]`); await c.cmd(`setblock ${at(8, 2, 21)} minecraft:oak_door[facing=east,half=upper]`);
  await c.cmd(`setblock ${at(6, 2, 20)} minecraft:glass_pane`);
  await fill(29, 1, 13, 31, 2, 13, 'cobblestone');
  await c.cmd(`setblock ${at(33, 1, 12)} minecraft:wall_torch[facing=west]`);
  // the tester builds a pillar beside the start, in the agent's sight
  await place(c, c.tester, v(a, [5, 1, 9]), v(a, [6, 1, 11]));
  await c.cmd(`give ${c.tester.username} minecraft:oak_log 3`);
  await c.tester.waitForTicks(5);
  const logs = c.tester.inventory.items().find((i) => i.name === 'oak_log');
  if (logs) await c.tester.equip(logs, 'hand');
  for (let y = 0; y < 3; y++) {
    const below = c.tester.blockAt(new Vec3(...world(a, 6, y, 11)));
    if (below) await Promise.race([c.tester.placeBlock(below, new Vec3(0, 1, 0)), sleep(3000)]).catch(() => {});
    await c.tester.waitForTicks(4);
  }
  // back to the arena edge, out of the way
  await place(c, c.tester, v(a, [a.size.x - 2, 1, 0]), v(a, a.start));
  const out: Array<{ pos: [number, number, number]; block: string }> = [];
  for (let x = 5; x <= 8; x++) for (let y = 1; y <= 4; y++) for (let z = 20; z <= 23; z++) {
    const p = world(a, x, y, z), b = c.agent.blockAt(new Vec3(...p))?.name ?? 'unloaded';
    if (b !== 'air') out.push({ pos: p, block: b });
  }
  for (const p of [[29, 1, 13], [30, 1, 13], [31, 1, 13], [29, 2, 13], [30, 2, 13], [31, 2, 13], [33, 1, 12], [6, 1, 11], [6, 2, 11], [6, 3, 11]] as Array<[number, number, number]>) {
    const w = world(a, ...p);
    out.push({ pos: w, block: c.agent.blockAt(new Vec3(...w))?.name ?? 'unloaded' });
  }
  return out;
}

function gatherScenario(name: string, item: string, n: number, timeoutS: number, opts: { hunger?: boolean; give?: Array<[string, number]>; expectFail?: string; water?: boolean; night?: boolean; builds?: boolean; start?: [number, number, number] } = {}): Scenario {
  let builds: Array<{ pos: [number, number, number]; block: string }> = [];
  // tunnelling for iron goes through the mound's stone (and any coal in the way), and with no rock left in sight, down through the soil
  const allowed = item === 'raw_iron' || item === 'iron_pickaxe' ? /_log$|^stone$|^iron_ore$|^coal_ore$|^dirt$|^grass_block$/ : item === 'cobblestone' || item === 'stone_pickaxe' ? /_log$|^stone$/ : /_log$/;
  return {
    name, arena: 'grove', timeoutS, rebuild: true,
    async setup(c, a) {
      await place(c, c.agent, v(a, opts.start ?? a.start), v(a, opts.start ? [40, 1, 16] : [12, 1, 16]));
      await setInventory(c, [...(opts.hunger ? [['bread', 4] as [string, number]] : []), ...(opts.give ?? [])]);
      if (opts.builds) builds = await buildPlayerStructures(c, a);
      // an aquifer inside the mound, between its west face and the buried iron: the tunnel opens onto it
      if (opts.night) await c.cmd('time set 14000');
      if (opts.water) { const [x0, y0, z0] = world(a, 38, 1, 10), [x1, y1, z1] = world(a, 38, 3, 22); await c.cmd(`fill ${x0} ${y0} ${z0} ${x1} ${y1} ${z1} minecraft:water`); }
    },
    async run(c, a) {
      const task = c.rt.arbiter.submit({ kind: 'have', item, count: n }, { slot: 'directive' })!;
      let drained = false, draining = false, minAir = 20, wetTicks = 0, sealedAt: number | null = null;
      const onTick = () => {
        if (opts.water && sealedAt === null && c.work.some((w) => w.kind === 'placed')) sealedAt = c.tick();
        minAir = Math.min(minAir, c.agent.oxygenLevel ?? 20);
        if ((c.agent.entity as unknown as { isInWater?: boolean }).isInWater) wetTicks++;
        // hunger strikes once, after the first block is mined: eat, then carry on gathering
        if (opts.hunger && !drained && !draining && c.work.some((w) => w.kind === 'mined')) {
          draining = true;
          void drainFood(c, 6).catch((e) => console.log(`drain: ${(e as Error).message}`)).finally(() => { draining = false; drained = true; });
        }
      };
      const ended = () => c.events.find((e) => e.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.ev.type));
      return {
        onTick,
        // with the aquifer: 20 s after the first seal shows the water stays out (it digs on for minutes otherwise)
        done: () => (Boolean(ended()) && !draining) || (sealedAt !== null && c.tick() - sealedAt > 400),
        evaluate: () => {
          const end = ended();
          const mined = c.work.filter((w) => w.kind === 'mined') as Array<Extract<WorkLog, { kind: 'mined' }> & { at: number }>;
          // picking up a table it put down itself is tidy, not stray
          const ours = new Set(c.work.filter((w) => w.kind === 'placed').map((w) => (w as { pos: number[] }).pos.join(',')));
          const stray = mined.filter((w) => !allowed.test(w.block) && !ours.has(w.pos.join(','))).map((w) => w.block);
          const [bx, by, bz] = world(a, 40, 2, 16);
          const buried = mined.filter((w) => w.pos[0] >= bx && w.pos[0] <= bx + 1 && w.pos[1] >= by && w.pos[1] <= by + 1 && w.pos[2] >= bz && w.pos[2] <= bz + 2);
          const dugBefore = (i: number, p: number[]) => mined.slice(0, i).some((m) => Math.abs(m.pos[0] - p[0]!) + Math.abs(m.pos[1] - p[1]!) + Math.abs(m.pos[2] - p[2]!) === 1);
          const unexposed = buried.filter((w) => !dugBefore(mined.indexOf(w), w.pos)).length;
          const inv: Record<string, number> = {};
          for (const it of c.agent.inventory.items()) inv[it.name] = (inv[it.name] ?? 0) + it.count;
          const meals = c.events.filter((e) => e.ev.task.slot === 'reflex:eat' && e.ev.type === 'done').length;
          const resumed = c.events.some((e) => e.ev.task.id === task.id && e.ev.type === 'resumed');
          const have = countOf(inv, item);
          const plugged = c.work.filter((w) => w.kind === 'placed' && /cobblestone|stone|dirt/.test((w as { block: string }).block)).length;
          // the player's builds, read back from the world: every block still there
          const broken = builds.filter((b) => c.agent.blockAt(new Vec3(...b.pos))?.name !== b.block).map((b) => `${b.block}@${b.pos.join(' ')}`);
          const unbuilt = builds.filter((b) => /^(air|unloaded)$/.test(b.block)).length;
          const spared = c.work.filter((w) => w.kind === 'spared').map((w) => `${(w as { block: string }).block}: ${(w as { why: string }).why}`);
          return {
            // with the aquifer: the tunnel is sealed where it opens onto the water and it never runs short of air (how it ends doesn't matter)
            pass: opts.water ? plugged > 0 && minAir >= 15 && stray.length === 0
              : (opts.expectFail ? end?.ev.type === 'failed' && end.ev.task.reason === opts.expectFail : end?.ev.type === 'done' && have >= n)
              && stray.length === 0 && unexposed === 0 && (!opts.hunger || (meals >= 1 && resumed)) && (!opts.night || plugged > 0)
              && broken.length === 0 && unbuilt === 0,
            reason: end ? `${end.ev.type}:${end.ev.task.reason ?? ''}` : 'not_ended',
            extra: {
              have, doneTick: end?.tick ?? null, mined: mined.length, stray, buried: buried.length, unexposed,
              crafted: c.work.filter((w) => w.kind === 'crafted').map((w) => (w as { item: string }).item),
              smelted: c.work.filter((w) => w.kind === 'smelted'),
              explores: c.work.filter((w) => w.kind === 'explore'),
              placed: c.work.filter((w) => w.kind === 'placed').length, plugged, minAir, wetTicks, meals, resumed, inv,
              ...(opts.builds ? { buildBlocks: builds.length, unbuilt, broken, spared } : {}),
            },
          };
        },
      };
    },
  };
}

// ---- travel that digs and places (A6) ------------------------------------------------------------

/**
 * Told to go somewhere walking can't reach (A6 "Travel digs and places blocks when that is what a
 * player would do"): one `earthworks` lane each. `at` goal (what chat and the mind's go-to ask for)
 * or, with `program`, a program's `goto`. Pass: it gets there (within 2 blocks), breaking only the
 * lane's natural blocks; `planks`: it fails saying someone's build is the only way, every plank intact.
 */
function travelScenario(name: string, lane: keyof typeof EARTHWORKS, give: Array<[string, number]>, o: {
  program?: boolean;
  timeoutS?: number;
  /** Use adventure mode to verify that travel stops when the server refuses its first dig. */
  refused?: boolean;
  /** Ask the agent to come to the tester at the goal. */
  come?: boolean;
  replaceFarLayer?: boolean;
} = {}): Scenario {
  const L = EARTHWORKS[lane];
  const allowed = lane === 'pit' ? /^(dirt|grass_block)$/ : /^stone$/;
  return {
    name, arena: 'earthworks', timeoutS: o.timeoutS ?? 90, rebuild: true,
    async setup(c, a) {
      await place(c, c.agent, v(a, [...L.start]), v(a, [...L.goal]));
      await setInventory(c, give);
      if (o.refused) await c.cmd(`gamemode adventure ${c.agent.username}`);
      if (o.come) await place(c, c.tester, v(a, [L.goal[0] + 1, L.goal[1], L.goal[2]]), v(a, [...L.start]));
    },
    async run(c, a) {
      const goal = v(a, [...L.goal]);
      const task = o.come
        ? c.rt.arbiter.submit({ kind: 'near_player', player: c.tester.username, distance: 3 }, { slot: 'directive' })!
        : o.program
        ? c.rt.arbiter.submit({ kind: 'program', label: name, program: validated(asModel({ maxTicks: 1600, check: null, body: [{ op: 'goto', pos: world(a, L.goal[0], L.goal[1], L.goal[2]), range: 1 }] }), c) }, { slot: 'directive' })!
        : c.rt.arbiter.submit({ kind: 'at', pos: [goal.x, goal.y, goal.z], range: 1.4 }, { slot: 'directive' })!;
      const ended = () => c.events.find((e) => e.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.ev.type));
      let replaced = false;
      return {
        onTick: () => {
          if (!o.replaceFarLayer || replaced || !c.work.some((w) => w.kind === 'travel_plan' && w.status === 'success' && w.dig > 0)) return;
          // Change the far layer after planning, while the bot still has to get through the near layer.
          replaced = true;
          void c.cmd(`fill ${world(a, 11, 1, 8).join(' ')} ${world(a, 11, 14, 14).join(' ')} minecraft:oak_planks`).catch((e) => console.log(`replace wall: ${(e as Error).message}`));
        },
        done: () => Boolean(ended()),
        cleanup: () => { if (o.refused) void c.cmd(`gamemode survival ${c.agent.username}`); },
        evaluate: () => {
          const end = ended();
          const me = c.agent.entity.position, dist = +me.distanceTo(goal).toFixed(2);
          const mined = c.work.filter((w) => w.kind === 'mined') as Array<Extract<WorkLog, { kind: 'mined' }>>;
          const placed = c.work.filter((w) => w.kind === 'placed').length;
          const plans = c.work.filter((w) => w.kind === 'travel_plan');
          const stray = mined.filter((w) => !allowed.test(w.block)).map((w) => `${w.block}@${w.pos.join(' ')}`);
          const reason = end ? `${end.ev.type}:${end.ev.task.reason ?? ''}` : 'not_ended';
          if (o.refused) {
            let missing = 0;
            const [x0, , z0] = world(a, 10, 1, 8);
            for (let dx = 0; dx < 2; dx++) for (let y = 1; y <= 14; y++) for (let dz = 0; dz < 7; dz++) if (c.agent.blockAt(new Vec3(x0 + dx, world(a, 0, y, 0)[1], z0 + dz))?.name !== 'stone') missing++;
            return { pass: end?.ev.type === 'failed' && /^refused/.test(end.ev.task.reason ?? '') && missing === 0 && mined.length <= 1, reason, extra: { missing, tries: mined.length, plans, dist } };
          }
          if (lane === 'planks' || o.replaceFarLayer) {
            let missing = 0;
            const [x0, y0, z0] = world(a, o.replaceFarLayer ? 11 : 10, 1, L.start[2] - 3);
            const layers = o.replaceFarLayer ? 1 : 2;
            for (let dx = 0; dx < layers; dx++) for (let dy = 0; dy < 14; dy++) for (let dz = 0; dz < 7; dz++) if (c.tester.blockAt(new Vec3(x0 + dx, y0 + dy, z0 + dz))?.name !== 'oak_planks') missing++;
            const onlyNaturalWork = mined.every((w) => o.replaceFarLayer && w.block === 'stone' && !w.built);
            return { pass: (!o.replaceFarLayer || replaced) && end?.ev.type === 'failed' && /^blocked_by_build/.test(end.ev.task.reason ?? '') && missing === 0 && onlyNaturalWork, reason, extra: { missing, mined: mined.length, plans, dist } };
          }
          const toTester = +me.distanceTo(c.tester.entity.position).toFixed(2);
          return { pass: end?.ev.type === 'done' && (o.come ? toTester <= 3.5 : dist <= 2) && stray.length === 0, reason, extra: { dist, ...(o.come ? { toTester } : {}), mined: mined.length, placed, stray, plans } };
        },
      };
    },
  };
}
const validated = (program: Program, c: Ctx): Program => {
  const r = validateProgram(JSON.parse(JSON.stringify(program)), { item: canonicalItem, exact: knownItem, players: [c.tester.username] });
  if (!r.ok) throw new Error(`invalid program: ${r.error}`);
  return r.value;
};

// ---- programs (A11): errands and primitives run by the interpreter as one task ------------------

const inv = (b: Bot, item: string) => b.inventory.items().filter((i) => i.name === item).reduce((n, i) => n + i.count, 0);
/** how many of an item a `data get block ... Items` answer lists (summed over slots) */
const countIn = (items: string, id: string) => items.split('}').filter((seg) => seg.includes(`minecraft:${id}"`)).reduce((n, seg) => n + Number(/count:\s*(\d+)/.exec(seg)?.[1] ?? 0), 0);

/** a program as a model writes it (optional fields left out): the scenario validates it before it runs */
const asModel = (p: unknown) => p as Program;
/** program_stair_drop: the agent's lowest feet y during the run */
let stairLow = Infinity;

/** Submit a program goal; the run ends when the task ends (plus `settleTicks`), and `judge` decides. */
function programScenario(name: string, timeoutS: number, o: {
  setup: (c: Ctx, a: Arena) => Promise<void>;
  program: (c: Ctx, a: Arena) => Program;
  judge: (c: Ctx, a: Arena, end: { type: string; reason?: string } | null) => Promise<Outcome> | Outcome;
  settleTicks?: number; onTick?: (c: Ctx) => void;
}): Scenario {
  return {
    name, arena: 'field', timeoutS, rebuild: true,
    setup: o.setup,
    async run(c, a) {
      const program = o.program(c, a);
      // what a model would send is validated first: the scenario programs must pass it too
      const v = validateProgram(JSON.parse(JSON.stringify(program)), { item: canonicalItem, exact: knownItem, players: [c.tester.username] });
      if (!v.ok) throw new Error(`invalid program: ${v.error}`);
      const task = c.rt.arbiter.submit({ kind: 'program', program: v.value, label: name }, { slot: 'directive' })!;
      const ended = () => c.events.find((e) => e.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.ev.type));
      let endTick: number | null = null, verdict: Outcome | null = null, judging = false;
      return {
        onTick: () => {
          o.onTick?.(c);
          const end = ended();
          if (end && endTick === null) endTick = c.tick();
          if (end && endTick !== null && !judging && c.tick() - endTick >= (o.settleTicks ?? 20)) {
            judging = true;
            void Promise.resolve(o.judge(c, a, { type: end.ev.type, reason: end.ev.task.reason })).then((r) => { verdict = r; }, (e) => { verdict = { pass: false, reason: `judge: ${(e as Error).message}` }; });
          }
        },
        done: () => verdict !== null,
        evaluate: () => verdict ?? { pass: false, reason: ended() ? 'not_judged' : 'not_ended' },
      };
    },
  };
}

async function chestItems(c: Ctx, at: [number, number, number]): Promise<string> {
  return c.cmd(`data get block ${at.join(' ')} Items`);
}

/** a workstation two blocks in front of the agent: open it, then the body; judged from the server's view of the inventory */
function stationScenario(name: string, block: string, items: Array<[string, number]>, body: (at: [number, number, number]) => Program['body'], judge: (nbt: string, c: Ctx, at: [number, number, number]) => { ok: boolean; extra: Record<string, unknown> } | Promise<{ ok: boolean; extra: Record<string, unknown> }>, o: { xp?: number; timeoutS?: number; before?: Program['body'] } = {}): Scenario {
  const at = (a: Arena) => world(a, 10, 1, 12);
  return programScenario(name, o.timeoutS ?? 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await c.cmd(`setblock ${at(a).join(' ')} minecraft:${block}`);
      await setInventory(c, items);
      await c.cmd(`xp set ${c.agent.username} 0 levels`);
      if (o.xp) await c.cmd(`xp add ${c.agent.username} ${o.xp} levels`);
    },
    program: (_c, a) => ({ maxTicks: (o.timeoutS ?? 60) * 16, check: null, body: [...(o.before ?? []), { op: 'open', pos: at(a) }, ...body(at(a)), { op: 'close', pos: null }] }),
    judge: async (c, a, end) => {
      const nbt = await c.cmd(`data get entity ${c.agent.username} Inventory`);
      const r = await judge(nbt, c, at(a));
      return { pass: end?.type === 'done' && r.ok, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { ...r.extra, inventory: nbt.slice(-300) } };
    },
  });
}

const STATIONS = (): Scenario[] => [
  stationScenario('anvil_rename', 'anvil', [['iron_sword', 1]], () => [
    { op: 'put', item: 'iron_sword', slot: 0, count: 1 }, { op: 'rename', text: 'Blade' }, { op: 'click', slot: 2, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /iron_sword/.test(nbt) && /Blade/.test(nbt), extra: { named: /Blade/.test(nbt) } }), { xp: 5 }),
  stationScenario('enchant_pickaxe', 'enchanting_table', [['iron_pickaxe', 1], ['lapis_lazuli', 3]], () => [
    { op: 'put', item: 'iron_pickaxe', slot: 0, count: 1 }, { op: 'put', item: 'lapis_lazuli', slot: 1, count: 'all' }, { op: 'wait', ticks: 5 },
    { op: 'button', id: 0, item: null }, { op: 'click', slot: 0, button: 'shift', hotbar: null }, { op: 'click', slot: 1, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /iron_pickaxe[^]*enchantments/.test(nbt) || /enchantments[^]*iron_pickaxe/.test(nbt), extra: { enchanted: /enchantments/.test(nbt) } }), { xp: 30 }),
  stationScenario('smithing_netherite', 'smithing_table', [['netherite_upgrade_smithing_template', 1], ['diamond_sword', 1], ['netherite_ingot', 1]], () => [
    { op: 'put', item: 'netherite_upgrade_smithing_template', slot: 0, count: 1 }, { op: 'put', item: 'diamond_sword', slot: 1, count: 1 }, { op: 'put', item: 'netherite_ingot', slot: 2, count: 1 },
    { op: 'click', slot: 3, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /netherite_sword/.test(nbt) && !/diamond_sword/.test(nbt), extra: { sword: /netherite_sword/.test(nbt) } })),
  stationScenario('grindstone_clean', 'grindstone', [['iron_sword[enchantments={sharpness:2}]', 1]], () => [
    { op: 'put', item: 'iron_sword', slot: 0, count: 1 }, { op: 'click', slot: 2, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /iron_sword/.test(nbt) && !/sharpness/.test(nbt), extra: { clean: !/sharpness/.test(nbt) } })),
  stationScenario('stonecutter_bricks', 'stonecutter', [['stone', 4]], () => [
    { op: 'put', item: 'stone', slot: 0, count: 'all' }, { op: 'button', id: null, item: 'stone_bricks' }, { op: 'click', slot: 1, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /stone_bricks/.test(nbt), extra: { bricks: /stone_bricks/.test(nbt) } })),
  stationScenario('loom_banner', 'loom', [['white_banner', 1], ['red_dye', 1]], () => [
    { op: 'put', item: 'white_banner', slot: 0, count: 1 }, { op: 'put', item: 'red_dye', slot: 1, count: 1 }, { op: 'button', id: 1, item: null },
    { op: 'click', slot: 3, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /white_banner/.test(nbt) && /banner_patterns/.test(nbt), extra: { patterned: /banner_patterns/.test(nbt) } })),
  stationScenario('brew_awkward', 'brewing_stand', [['potion[potion_contents={potion:"minecraft:water"}]', 3], ['nether_wart', 1], ['blaze_powder', 1]], () => [
    { op: 'put', item: 'potion', slot: 0, count: 1 }, { op: 'put', item: 'potion', slot: 1, count: 1 }, { op: 'put', item: 'potion', slot: 2, count: 1 },
    { op: 'put', item: 'blaze_powder', slot: 4, count: 1 }, { op: 'put', item: 'nether_wart', slot: 3, count: 1 },
    { op: 'wait_until', cond: { test: 'not', of: { test: 'contains', item: 'nether_wart', count: 1 } }, ticks: 600 },
    { op: 'wait', ticks: 5 },
    { op: 'click', slot: 0, button: 'shift', hotbar: null }, { op: 'click', slot: 1, button: 'shift', hotbar: null }, { op: 'click', slot: 2, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: (nbt.match(/awkward/g) ?? []).length === 3, extra: { awkward: (nbt.match(/awkward/g) ?? []).length } }), { timeoutS: 50 }),
  // a villager's offer: one emerald for six bread, bought twice
  programScenario('trade_villager', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [x, y, z] = world(a, 10, 1, 13);
      await c.cmd(`summon minecraft:villager ${x + 0.5} ${y} ${z + 0.5} {NoAI:1b,Invulnerable:1b,PersistenceRequired:1b,VillagerData:{profession:"minecraft:farmer",level:2,type:"minecraft:plains"},Offers:{Recipes:[{buy:{id:"minecraft:emerald",count:1},sell:{id:"minecraft:bread",count:6},maxUses:12,rewardExp:0b}]}}`);
      await setInventory(c, [['emerald', 3]]);
      for (let i = 0; i < 40 && !Object.values(c.agent.entities).some((e) => e.name === 'villager'); i++) await c.agent.waitForTicks(1);
    },
    program: (c) => ({ maxTicks: 1200, check: null, body: [{ op: 'trade', target: { entity: Object.values(c.agent.entities).find((e) => e.name === 'villager')?.id ?? 0 }, index: 0, count: 2 }] }),
    judge: (c, _a, end) => ({ pass: end?.type === 'done' && inv(c.agent, 'bread') === 12 && inv(c.agent, 'emerald') === 1, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { bread: inv(c.agent, 'bread'), emerald: inv(c.agent, 'emerald') } }),
  }),
  // cast into a pool, reel in on a bite, the catch comes to us
  programScenario('fish_pool', 75, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [x, y, z] = world(a, 8, 0, 13);
      await c.cmd(`fill ${x} ${y - 1} ${z} ${x + 4} ${y} ${z + 4} minecraft:water`);
      await setInventory(c, [['fishing_rod', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 1400, check: null, body: [{ op: 'look', at: { pos: world(a, 10, 0, 15) } }, { op: 'fish', ticks: 1200 }] }),
    judge: (c, _a, end) => {
      const caught = c.agent.inventory.items().filter((i) => i.name !== 'fishing_rod').map((i) => i.name);
      return { pass: end?.type === 'done' && caught.length > 0, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { caught } };
    },
  }),
];

const PROGRAM_SCENARIOS: Scenario[] = [
  // "give me 6 cobble": walk to the player, look at them, throw six; they pick them up
  programScenario('give_items', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [20, 1, 20]));
      await place(c, c.tester, v(a, [18, 1, 16]), v(a, [10, 1, 10]));
      await c.cmd(`clear ${c.tester.username}`);
      await setInventory(c, [['cobblestone', 10], ['bread', 2]]);
    },
    program: (c) => giveProgram(c.tester.username, 'cobblestone', 6),
    settleTicks: 40,
    judge: (c, _a, end) => {
      const got = inv(c.tester, 'cobblestone'), left = inv(c.agent, 'cobblestone');
      return { pass: end?.type === 'done' && got === 6 && left === 4, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { testerGot: got, agentLeft: left } };
    },
  }),
  // "put the wheat in that chest": walk over, open, deposit all, close
  programScenario('chest_store', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [20, 1, 10]));
      await c.cmd(`setblock ${world(a, 18, 1, 13).join(' ')} minecraft:chest`);
      await setInventory(c, [['wheat', 12], ['bread', 2]]);
    },
    program: (_c, a) => chestProgram('deposit', world(a, 18, 1, 13), 'wheat', 'all'),
    judge: async (c, a, end) => {
      const items = await chestItems(c, world(a, 18, 1, 13));
      const inChest = countIn(items, 'wheat') === 12;
      const left = inv(c.agent, 'wheat');
      return { pass: end?.type === 'done' && left === 0 && inChest, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { agentLeft: left, chest: items.slice(-160) } };
    },
  }),
  // "get 3 iron from the chest"
  programScenario('chest_take', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [20, 1, 10]));
      await c.cmd(`setblock ${world(a, 16, 1, 6).join(' ')} minecraft:barrel{Items:[{Slot:4b,id:"minecraft:iron_ingot",count:5},{Slot:5b,id:"minecraft:apple",count:2}]}`);
      await setInventory(c, [['bread', 2]]);
    },
    program: (_c, a) => chestProgram('withdraw', world(a, 16, 1, 6), 'iron_ingot', 3),
    judge: async (c, a, end) => {
      const got = inv(c.agent, 'iron_ingot');
      const items = await chestItems(c, world(a, 16, 1, 6));
      return { pass: end?.type === 'done' && got === 3 && countIn(items, 'iron_ingot') === 2 && countIn(items, 'apple') === 2, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { got, barrel: items.slice(-200) } };
    },
  }),
  programScenario('protect_deliberate', 30, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 12]));
      await c.cmd(`setblock ${world(a, 10, 1, 12).join(' ')} minecraft:oak_planks`);
      await setInventory(c, [['wooden_axe', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 500, check: null, body: [{ op: 'mine', pos: world(a, 10, 1, 12) }] }),
    judge: (c, a, end) => {
      const target = new Vec3(...world(a, 10, 1, 12));
      const after = c.tester.blockAt(target)?.name;
      const mined = c.work.find((w) => w.kind === 'mined' && target.equals(new Vec3(...w.pos)));
      const built = mined?.kind === 'mined' ? mined.built : undefined;
      return { pass: end?.type === 'done' && after === 'air' && Boolean(built), reason: `${end?.type}:${end?.reason ?? ''}`, extra: { after, built } };
    },
  }),
  // raw inputs: turn, hold keys, hotbar, equip, place a block, mine it back, open a door, say
  programScenario('program_basics', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [dx, dy, dz] = world(a, 12, 1, 16);
      await c.cmd(`setblock ${dx} ${dy} ${dz} minecraft:oak_door[half=lower,facing=west]`);
      await c.cmd(`setblock ${dx} ${dy + 1} ${dz} minecraft:oak_door[half=upper,facing=west]`);
      await setInventory(c, [['cobblestone', 4], ['stone_pickaxe', 1], ['bread', 2]]);
    },
    program: (_c, a) => ({ maxTicks: 1200, check: null, body: [
      { op: 'turn', yaw: 0, pitch: 0 }, // face south (+z)
      { op: 'keys', keys: ['forward'], ticks: 15 },
      { op: 'hotbar', slot: 2 },
      { op: 'equip', item: 'cobblestone', to: 'hand' },
      { op: 'place', item: 'cobblestone', pos: world(a, 10, 1, 15) },
      { op: 'if', cond: { test: 'block', pos: world(a, 10, 1, 15), is: 'cobblestone' }, then: [{ op: 'say', text: 'placed it' }], else: [{ op: 'fail', reason: 'not placed' }] },
      { op: 'equip', item: 'stone_pickaxe', to: 'hand' },
      { op: 'mine', pos: world(a, 10, 1, 15) },
      { op: 'approach', target: { pos: world(a, 12, 1, 16) }, distance: 2.5 },
      { op: 'use_on', pos: world(a, 12, 1, 16) },
      { op: 'wait', ticks: 5 },
      { op: 'repeat', times: 3, until: null, do: [{ op: 'keys', keys: ['jump'], ticks: 2 }, { op: 'wait', ticks: 10 }] },
    ] }),
    settleTicks: 10,
    judge: (c, a, end) => {
      const placed = c.work.some((w) => w.kind === 'placed' && w.block === 'cobblestone');
      const mined = c.work.some((w) => w.kind === 'mined' && w.block === 'cobblestone');
      const door = c.agent.blockAt(new Vec3(...world(a, 12, 1, 16)));
      const open = (door?.getProperties() as { open?: boolean } | undefined)?.open === true;
      const moved = c.agent.entity.position.z > world(a, 10, 1, 10)[2] + 1.5; // walked south from z=10.5
      return { pass: end?.type === 'done' && placed && mined && open, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { placed, mined, doorOpen: open, moved, z: +c.agent.entity.position.z.toFixed(2) } };
    },
  }),
  // its own staircase mines into an aquifer behind a wall (A8 mission 7, seed 2 drowned so): the
  // mine step seals the opening with a block it carries and fails, and no water reaches it
  programScenario('program_aquifer', 45, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 12]), v(a, [10, 1, 20]));
      // a stone box (x 8-12, y 1-4, z 13-17): its north face (z=13) is the wall it mines, water fills the inside
      const [x0, y0, z0] = world(a, 8, 1, 13), [x1, y1, z1] = world(a, 12, 4, 17);
      await c.cmd(`fill ${x0} ${y0} ${z0} ${x1} ${y1} ${z1} minecraft:stone`);
      const [w0x, w0y, w0z] = world(a, 9, 1, 14), [w1x, w1y, w1z] = world(a, 11, 3, 16);
      await c.cmd(`fill ${w0x} ${w0y} ${w0z} ${w1x} ${w1y} ${w1z} minecraft:water`);
      await setInventory(c, [['cobblestone', 8], ['stone_pickaxe', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 600, check: null, body: [
      { op: 'mine', pos: world(a, 10, 2, 13) },
      { op: 'mine', pos: world(a, 10, 1, 13) },
      { op: 'goto', pos: world(a, 10, 1, 13), range: 0.5 },
    ] }),
    settleTicks: 60,
    judge: (c, a, end) => {
      const wall = c.agent.blockAt(new Vec3(...world(a, 10, 2, 13)))?.name ?? '?';
      const feet = c.agent.entity.position.floored();
      const wet = [0, 1].map((dy) => c.agent.blockAt(feet.offset(0, dy, 0))?.name ?? '').filter((n) => /water/.test(n));
      const sealed = c.work.some((w) => w.kind === 'placed');
      const air = c.agent.oxygenLevel ?? 20;
      return { pass: end?.type === 'failed' && /water_behind/.test(end.reason ?? '') && sealed && wall !== 'water' && wall !== 'air' && wet.length === 0, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { wall, sealed, wet: wet.length, air } };
    },
  }),
  // its own staircase mines through the bottom of a 4-thick slab over a deep drop (A11 grove
  // sessions 3dc0bfc and 9cdf6d8: Opus's "stair down" fell ~50 blocks): the step that opens the
  // hole must not walk it in (the drop falling down the shaft is not worth chasing), and the
  // goto onto the hole is refused
  programScenario('program_stair_drop', 60, {
    async setup(c, a) {
      const [x0, y0, z0] = world(a, 6, 20, 6), [x1, y1, z1] = world(a, 14, 23, 18);
      await c.cmd(`fill ${x0} ${y0} ${z0} ${x1} ${y1} ${z1} minecraft:stone`);
      await setInventory(c, [['stone_pickaxe', 1]]);
      await place(c, c.agent, v(a, [10, 24, 10]), v(a, [10, 24, 20]));
      stairLow = Infinity;
    },
    // as the model wrote it: three cells per step (head, feet, floor-to-be), then step down
    program: (_c, a) => ({ maxTicks: 1600, check: null, body: [0, 1, 2, 3].flatMap((i) => [
      { op: 'mine' as const, pos: world(a, 10, 25 - i, 11 + i) },
      { op: 'mine' as const, pos: world(a, 10, 24 - i, 11 + i) },
      { op: 'mine' as const, pos: world(a, 10, 23 - i, 11 + i) },
      { op: 'goto' as const, pos: world(a, 10, 23 - i, 11 + i), range: 0.5 },
    ]) }),
    settleTicks: 40,
    onTick: (c) => { const y = c.agent.entity.position.y; stairLow = Math.min(stairLow, y); },
    judge: (c, a, end) => {
      const low = stairLow; stairLow = Infinity;
      const floor = world(a, 0, 20, 0)[1]; // the slab's bottom layer: standing on it, feet are at floor + 1
      return { pass: low >= floor + 0.9 && c.agent.health > 0 && end?.type === 'failed' && /nothing to stand on/.test(end.reason ?? ''), reason: `${end?.type}:${end?.reason ?? ''}`, extra: { lowestFeetAboveFloor: +(low - floor).toFixed(2), health: c.agent.health } };
    },
  }),
  // "sleep in that bed" at night
  programScenario('sleep_bed', 60, {
    async setup(c, a) {
      await c.cmd('time set 13000');
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [14, 1, 14]));
      const [bx, by, bz] = world(a, 14, 1, 14);
      await c.cmd(`setblock ${bx} ${by} ${bz} minecraft:red_bed[part=foot,facing=south]`);
      await c.cmd(`setblock ${bx} ${by} ${bz + 1} minecraft:red_bed[part=head,facing=south]`);
      await setInventory(c, [['bread', 2]]);
    },
    program: (_c, a) => ({ maxTicks: 1200, check: null, body: [
      { op: 'approach', target: { pos: world(a, 14, 1, 14) }, distance: 2.5 },
      { op: 'sleep', pos: world(a, 14, 1, 14) },
      { op: 'wait', ticks: 40 },
    ] }),
    onTick: (c) => { if (c.agent.isSleeping) slept = true; },
    judge: async (c, _a, end) => {
      const was = slept; slept = false;
      if (c.agent.isSleeping) try { await c.agent.wake(); } catch { /* already up */ }
      await c.cmd('time set day');
      return { pass: end?.type === 'done' && was, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { slept: was } };
    },
  }),

  // the body's own inputs: sneak and sprint (seen by the other player), inventory clicks (split a
  // stack into a slot, swap a slot with the off-hand), the F key, eating with `use`
  programScenario('body_inputs', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await place(c, c.tester, v(a, [16, 1, 14]), v(a, [10, 1, 10]));
      await setInventory(c, [['cobblestone', 10], ['iron_sword', 1], ['bread', 4]]);
      c.agent.setQuickBarSlot(0);
      await drainFood(c, 17); // hungry enough to eat, not enough for the eating reflex (14)
      seenFlags = 0; foodBefore = c.agent.food;
    },
    program: () => ({ maxTicks: 1200, check: null, body: [
      { op: 'turn', yaw: 0, pitch: 0 },
      { op: 'keys', keys: ['sneak'], ticks: 20 },
      { op: 'keys', keys: ['forward', 'sprint'], ticks: 20 },
      { op: 'put', item: 'cobblestone', slot: 20, count: 4 }, // inventory slot 20 (main), from hotbar slot 36
      { op: 'click', slot: 37, button: 'swap', hotbar: 0 }, // number key 1 over the sword: it trades places with the cobblestone in hotbar 0
      { op: 'swap_hands' }, // F: the sword (now in hand) to the off-hand
      { op: 'equip', item: 'bread', to: 'hand' },
      { op: 'use', ticks: 40, offhand: false },
    ] }),
    onTick: (c) => { const e = c.tester.players[c.agent.username]?.entity; const f = (e?.metadata as unknown[] | undefined)?.[0]; if (typeof f === 'number') seenFlags |= f; },
    settleTicks: 20,
    judge: async (c, _a, end) => {
      const invNbt = await c.cmd(`data get entity ${c.agent.username} Inventory`);
      const off = await c.cmd(`data get entity ${c.agent.username} equipment.offhand`);
      const slot = (n: number) => new RegExp(`\\{[^{}]*Slot: ${n}b[^{}]*\\}`).exec(invNbt)?.[0] ?? '';
      const split = /cobblestone/.test(slot(20)) && /count: 4\b/.test(slot(20));
      const swapped = /cobblestone/.test(slot(1)) && /count: 6\b/.test(slot(1)) && !slot(0);
      const offhand = /iron_sword/.test(off);
      const sneak = (seenFlags & 0x02) !== 0, sprint = (seenFlags & 0x08) !== 0, ate = c.agent.food > foodBefore;
      return { pass: end?.type === 'done' && split && swapped && offhand && sneak && sprint && ate, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { split, swapped, offhand, sneak, sprint, ate, foodBefore, food: c.agent.food, inv: invNbt.slice(-240), off: off.slice(-120) } };
    },
  }),
  // the craft primitive: sticks and a table in the 2x2 grid, then a pickaxe at the placed table
  programScenario('craft_prim', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await setInventory(c, [['oak_planks', 9]]);
    },
    program: (_c, a) => ({ maxTicks: 1200, check: { test: 'has', item: 'wooden_pickaxe', count: 1 }, body: [
      { op: 'craft', item: 'stick', count: 4 },
      { op: 'craft', item: 'crafting_table', count: 1 },
      { op: 'place', item: 'crafting_table', pos: world(a, 10, 1, 12) },
      { op: 'craft', item: 'wooden_pickaxe', count: 1 },
    ] }),
    judge: (c, _a, end) => ({ pass: end?.type === 'done' && inv(c.agent, 'wooden_pickaxe') === 1, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { pickaxe: inv(c.agent, 'wooden_pickaxe'), sticks: inv(c.agent, 'stick') } }),
  }),
  // raise a shield (held use, off-hand) and loose an arrow (hold use with a bow, then let go), seen by the other player
  programScenario('shield_bow', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await place(c, c.tester, v(a, [16, 1, 12]), v(a, [10, 1, 10]));
      await setInventory(c, [['shield', 1], ['bow', 1], ['arrow', 4]]);
      seenHands = 0;
    },
    program: () => ({ maxTicks: 600, check: null, body: [
      { op: 'equip', item: 'shield', to: 'off-hand' }, { op: 'turn', yaw: 0, pitch: 0 }, { op: 'use', ticks: 20, offhand: true },
      { op: 'equip', item: 'bow', to: 'hand' }, { op: 'turn', yaw: 0, pitch: -10 }, { op: 'use', ticks: 25, offhand: false }, { op: 'wait', ticks: 10 },
    ] }),
    onTick: (c) => { const e = c.tester.players[c.agent.username]?.entity; const f = (e?.metadata as unknown[] | undefined)?.[8]; if (typeof f === 'number') seenHands |= (f & 0x01 ? (f & 0x02 ? 2 : 1) : 0); },
    judge: (c, _a, end) => {
      const arrows = inv(c.agent, 'arrow'), shield = (seenHands & 2) !== 0, drew = (seenHands & 1) !== 0;
      return { pass: end?.type === 'done' && shield && drew && arrows === 3, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { shieldRaised: shield, bowDrawn: drew, arrows } };
    },
  }),
  // steer a boat down a channel with the movement keys, get out at the end
  programScenario('boat_steer', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [x, y, z] = world(a, 9, 0, 12);
      await c.cmd(`fill ${x} ${y} ${z} ${x + 2} ${y} ${z + 14} minecraft:water`);
      await setInventory(c, [['bread', 1]]);
      boatId = await summon(c, 'oak_boat', new Vec3(x + 1.5, y + 0.6, z + 1.5), '{Rotation:[0f,0f]}');
      boatZ0 = c.agent.entities[boatId]?.position.z ?? 0;
    },
    program: () => ({ maxTicks: 900, check: null, body: [
      { op: 'mount', target: { entity: boatId } }, { op: 'keys', keys: ['forward'], ticks: 60 }, { op: 'wait', ticks: 10 }, { op: 'dismount' },
    ] }),
    judge: async (c, a, end) => {
      // the server's view: where the boat is, and whether the agent is still in it
      const [x, y, z] = world(a, 10, 0, 18);
      const pos = await c.cmd(`data get entity @e[type=minecraft:oak_boat,limit=1,sort=nearest,x=${x},y=${y},z=${z}] Pos`);
      const bz = Number(/\[[-\d.]+d, [-\d.]+d, ([-\d.]+)d\]/.exec(pos)?.[1] ?? NaN), moved = +(bz - boatZ0).toFixed(1);
      const riding = /RootVehicle/.test(await c.cmd(`data get entity ${c.agent.username}`));
      return { pass: end?.type === 'done' && moved >= 3 && !riding, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { boatMoved: moved, stillRiding: riding, boatPos: pos.slice(-60) } };
    },
  }),
  // ride a tame, saddled horse south across the field and get off
  programScenario('ride_horse', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      horseId = await summon(c, 'horse', new Vec3(...world(a, 10, 1, 12)).offset(0.5, 0, 0.5), '{Tame:1b,PersistenceRequired:1b,Rotation:[0f,0f],equipment:{saddle:{id:"minecraft:saddle",count:1}}}');
      await setInventory(c, [['bread', 1]]);
      horseZ0 = c.agent.entities[horseId]?.position.z ?? 0;
    },
    program: () => ({ maxTicks: 900, check: null, body: [
      { op: 'mount', target: { entity: horseId } }, { op: 'turn', yaw: 0, pitch: 0 }, { op: 'keys', keys: ['forward'], ticks: 60 }, { op: 'dismount' },
    ] }),
    judge: async (c, a, end) => {
      const [x, y, z] = world(a, 10, 1, 18);
      const pos = await c.cmd(`data get entity @e[type=minecraft:horse,limit=1,sort=nearest,x=${x},y=${y},z=${z}] Pos`);
      const hz = Number(/\[[-\d.]+d, [-\d.]+d, ([-\d.]+)d\]/.exec(pos)?.[1] ?? NaN), moved = +(hz - horseZ0).toFixed(1);
      const riding = /RootVehicle/.test(await c.cmd(`data get entity ${c.agent.username}`));
      return { pass: end?.type === 'done' && moved >= 4 && !riding, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { horseMoved: moved, stillRiding: riding, horsePos: pos.slice(-60) } };
    },
  }),
  // a minecart down a line of rails, pushed with the forward key (the server moves minecarts)
  programScenario('minecart_ride', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [x, y, z] = world(a, 10, 1, 12);
      await c.cmd(`fill ${x} ${y} ${z} ${x} ${y} ${z + 14} minecraft:rail[shape=north_south]`);
      cartId = await summon(c, 'minecart', new Vec3(x + 0.5, y, z + 0.5), '{}');
      await setInventory(c, [['bread', 1]]);
      cartZ0 = c.agent.entities[cartId]?.position.z ?? 0;
    },
    program: () => ({ maxTicks: 900, check: null, body: [
      { op: 'mount', target: { entity: cartId } }, { op: 'turn', yaw: 0, pitch: 0 }, { op: 'keys', keys: ['forward'], ticks: 60 }, { op: 'wait', ticks: 20 }, { op: 'dismount' },
    ] }),
    judge: async (c, a, end) => {
      const [x, y, z] = world(a, 10, 1, 18);
      const pos = await c.cmd(`data get entity @e[type=minecraft:minecart,limit=1,sort=nearest,x=${x},y=${y},z=${z}] Pos`);
      const mz = Number(/\[[-\d.]+d, [-\d.]+d, ([-\d.]+)d\]/.exec(pos)?.[1] ?? NaN), moved = +(mz - cartZ0).toFixed(1);
      const riding = /RootVehicle/.test(await c.cmd(`data get entity ${c.agent.username}`));
      return { pass: end?.type === 'done' && moved >= 2 && !riding, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { cartMoved: moved, stillRiding: riding } };
    },
  }),
  // a written book on a lectern, turned to page 2
  programScenario('lectern_read', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await c.cmd(`setblock ${world(a, 10, 1, 12).join(' ')} minecraft:lectern[facing=north]`);
      await setInventory(c, [['written_book[written_book_content={title:"Notes",author:"Tester",pages:["one","two","three"]}]', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 600, check: null, body: [
      { op: 'equip', item: 'written_book', to: 'hand' }, { op: 'use_on', pos: world(a, 10, 1, 12) }, { op: 'wait', ticks: 5 },
      { op: 'open', pos: world(a, 10, 1, 12) }, { op: 'button', id: 2, item: null }, { op: 'close', pos: null },
    ] }),
    judge: async (c, a, end) => {
      const b = await c.cmd(`data get block ${world(a, 10, 1, 12).join(' ')}`);
      const onIt = /Book/.test(b), page = Number(/Page: (\d+)/.exec(b)?.[1] ?? -1);
      return { pass: end?.type === 'done' && onIt && page === 1, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { bookOn: onIt, page } };
    },
  }),
  // make a map (use an empty one), then zoom it out at a cartography table with paper
  stationScenario('cartography_zoom', 'cartography_table', [['map', 1], ['paper', 1]], () => [
    { op: 'put', item: 'filled_map', slot: 0, count: 1 }, { op: 'put', item: 'paper', slot: 1, count: 1 }, { op: 'wait', ticks: 3 }, { op: 'click', slot: 2, button: 'shift', hotbar: null },
  ], (nbt) => ({ ok: /filled_map/.test(nbt) && !/paper/.test(nbt) && /map_post_processing|"minecraft:map_id"/.test(nbt), extra: { map: /filled_map/.test(nbt), paperUsed: !/paper/.test(nbt) } }),
  { before: [{ op: 'equip', item: 'map', to: 'hand' }, { op: 'use', ticks: 0, offhand: false }, { op: 'wait', ticks: 10 }] }),
  // put planks in a crafter's grid (a container players fill by hand)
  stationScenario('crafter_fill', 'crafter', [['oak_planks', 4]], () => [{ op: 'put', item: 'oak_planks', slot: 0, count: 1 }, { op: 'put', item: 'oak_planks', slot: 4, count: 2 }],
    async (_nbt, c, at) => { const b = await c.cmd(`data get block ${at.join(' ')} Items`); const n = countIn(b, 'oak_planks'); return { ok: n === 3 && inv(c.agent, 'oak_planks') === 1, extra: { inCrafter: n, crafter: b.slice(-160) } }; }),
  // a beacon on a 3x3 iron pyramid: pay an iron ingot, choose haste
  programScenario('beacon_power', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      const [x, y, z] = world(a, 10, 1, 13);
      await c.cmd(`fill ${x - 1} ${y} ${z - 1} ${x + 1} ${y} ${z + 1} minecraft:iron_block`);
      await c.cmd(`setblock ${x} ${y + 1} ${z} minecraft:beacon`);
      await setInventory(c, [['iron_ingot', 1]]);
      await c.agent.waitForTicks(85); // a beacon checks its pyramid every 80 ticks
    },
    program: (_c, a) => ({ maxTicks: 600, check: null, body: [
      { op: 'open', pos: world(a, 10, 2, 13) }, { op: 'put', item: 'iron_ingot', slot: 0, count: 1 }, { op: 'beacon', primary: 'haste', secondary: null }, { op: 'close', pos: null },
    ] }),
    judge: async (c, a, end) => {
      const b = await c.cmd(`data get block ${world(a, 10, 2, 13).join(' ')}`);
      const haste = /primary_effect: "minecraft:haste"/.test(b), paid = inv(c.agent, 'iron_ingot') === 0;
      return { pass: end?.type === 'done' && haste && paid, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { haste, paid, beacon: b.slice(-160) } };
    },
  }),
  // write two pages in a book and quill and sign it
  programScenario('write_book', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await setInventory(c, [['writable_book', 1]]);
    },
    program: () => ({ maxTicks: 600, check: null, body: [{ op: 'write_book', pages: ['Day one', 'Found iron'], title: 'Log' }] }),
    judge: async (c, _a, end) => {
      const nbt = await c.cmd(`data get entity ${c.agent.username} Inventory`);
      const ok = /written_book/.test(nbt) && /Log/.test(nbt) && /Found iron/.test(nbt);
      return { pass: end?.type === 'done' && ok, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { signed: ok, inv: nbt.slice(-200) } };
    },
  }),
  // step off a 16-block tower wearing an elytra and glide down (the other player sees the flying flag)
  // A11 "input combinations": three things no single step does, composed from `input` frames and judged from the server's view
  // a sprint-jump critical hit: a wooden sword does 4 to a cow, 6 as a critical (10 hp, NoAI so it stays put)
  programScenario('input_crit', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await place(c, c.tester, v(a, [16, 1, 8]), v(a, [10, 1, 10]));
      await setInventory(c, [['wooden_sword', 1]], 'wooden_sword');
      await c.cmd('kill @e[type=minecraft:cow]'); await c.agent.waitForTicks(5); // the last rep's cow must not be taken for this one
      cowId = await summon(c, 'cow', v(a, [10, 1, 14]), '{NoAI:1b,PersistenceRequired:1b,Health:10f}');
      await c.agent.waitForTicks(20); // full attack strength
    },
    program: () => { const T = { entity: cowId }; return asModel({ maxTicks: 200, check: null, body: [{ op: 'input', frames: [
      { ticks: 8, look: T }, { ticks: 1, keys: ['forward', 'sprint', 'jump'], look: T }, { ticks: 14, keys: ['forward'], look: T, until: { test: 'falling' } }, { ticks: 1, look: T, attack: true }, { ticks: 10 },
    ] }] }); },
    judge: async (c, a, end) => {
      const [x, y, z] = world(a, 10, 1, 14);
      const hp = Number(/([\d.]+)f/.exec(await c.cmd(`data get entity @e[type=minecraft:cow,limit=1,sort=nearest,x=${x},y=${y},z=${z}] Health`))?.[1] ?? NaN);
      // 4 left is a critical (6 damage); 6 left a plain hit; 10 a miss
      return { pass: end?.type === 'done' && hp <= 4.5, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { cowHealth: hp, critical: hp <= 4.5, hit: hp < 10 } };
    },
  }),
  // "approach the cow to distance 6" (a throw's range) ends about 6 off, not where the coast took it
  // (it stopped ~0.4 inside before: a splash potion from there grazed the thrower, uncommon set)
  programScenario('approach_distance', 45, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 4]), v(a, [12, 1, 20]));
      await c.cmd('kill @e[type=minecraft:cow]'); await c.agent.waitForTicks(5);
      cowId = await summon(c, 'cow', v(a, [14, 1, 18]), '{NoAI:1b,PersistenceRequired:1b}');
    },
    program: () => asModel({ maxTicks: 600, check: null, body: [{ op: 'approach', target: { entity: cowId }, distance: 6 }] }),
    judge: (c, a, end) => {
      const [x, , z] = world(a, 14.5, 1, 18.5), me = c.agent.entity.position, d = Math.hypot(me.x - x, me.z - z);
      return { pass: end?.type === 'done' && d >= 5.75 && d <= 6.4, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { flatDistance: +d.toFixed(2) } };
    },
  }),
  // strafe sideways while drawing a bow at a cow 8 blocks off, loose it: the server sees the bow drawn while we move, and the cow hurt
  programScenario('input_bow_strafe', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await place(c, c.tester, v(a, [16, 1, 8]), v(a, [10, 1, 10]));
      await setInventory(c, [['bow', 1], ['arrow', 4]], 'bow');
      await c.cmd('kill @e[type=minecraft:cow]'); await c.agent.waitForTicks(5);
      cowId = await summon(c, 'cow', v(a, [10, 1, 18]), '{NoAI:1b,PersistenceRequired:1b,Health:10f}');
      strafeX0 = c.agent.entity.position.x; strafedDrawing = 0;
    },
    program: () => { const T = { entity: cowId }; return asModel({ maxTicks: 300, check: null, body: [{ op: 'input', frames: [
      { ticks: 8, look: T }, { ticks: 14, keys: ['left'], look: T, use: true }, { ticks: 14, keys: ['right'], look: T, use: true }, { ticks: 8, look: T, use: true }, { ticks: 20, look: T },
    ] }] }); },
    onTick: (c) => {
      const e = c.tester.players[c.agent.username]?.entity, f = (e?.metadata as unknown[] | undefined)?.[8];
      if (e && typeof f === 'number' && (f & 0x01)) strafedDrawing = Math.max(strafedDrawing, Math.abs(e.position.x - strafeX0));
    },
    judge: async (c, a, end) => {
      const [x, y, z] = world(a, 10, 1, 18);
      const hp = Number(/([\d.]+)f/.exec(await c.cmd(`data get entity @e[type=minecraft:cow,limit=1,sort=nearest,x=${x},y=${y},z=${z}] Health`))?.[1] ?? 0); // no cow: the arrow killed it (a full-draw critical does up to 10)
      const arrows = inv(c.agent, 'arrow'), moved = +strafedDrawing.toFixed(2);
      return { pass: end?.type === 'done' && moved >= 1 && arrows === 3 && hp < 10, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { movedWhileDrawing: moved, arrows, cowHealth: hp } };
    },
  }),
  // sneak backwards off the end of the ground over a pit, placing cobblestone on the face looked at: a bridge, never falling in
  programScenario('input_bridge', 60, {
    async setup(c, a) {
      const [x0, , z0] = world(a, 8, 0, 3), [x1, , z1] = world(a, 12, 0, 9), [, y1] = world(a, 0, 0, 0);
      await c.cmd(`fill ${x0} ${y1 - 5} ${z0} ${x1} ${y1} ${z1} minecraft:air`);
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await place(c, c.tester, v(a, [16, 1, 12]), v(a, [10, 1, 10]));
      await setInventory(c, [['cobblestone', 16]], 'cobblestone');
      bridgeLowest = Infinity;
    },
    // aimed with a turn step first (as Opus 5.5 wrote it): the frames hold that camera
    program: () => asModel({ maxTicks: 300, check: null, body: [{ op: 'turn', yaw: 0, pitch: 85 }, { op: 'input', frames: [
      { ticks: 110, keys: ['back', 'sneak'], use: true }, { ticks: 5 },
    ] }] }),
    onTick: (c) => { bridgeLowest = Math.min(bridgeLowest, c.agent.entity.position.y); },
    judge: async (c, a, end) => {
      let laid = 0;
      for (let dz = 9; dz >= 3; dz--) { const [x, y, z] = world(a, 10, 0, dz); if (/passed/.test(await c.cmd(`execute if block ${x} ${y} ${z} minecraft:cobblestone`))) laid++; else break; }
      const [, floorY] = world(a, 0, 1, 0), fell = bridgeLowest < floorY - 0.5;
      const out = +(world(a, 0, 0, 10)[2] + 0.5 - c.agent.entity.position.z).toFixed(1);
      return { pass: end?.type === 'done' && laid >= 4 && !fell, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { blocksLaid: laid, fell, blocksOut: out, cobbleLeft: inv(c.agent, 'cobblestone') } };
    },
  }),
  programScenario('elytra_glide', 60, {
    async setup(c, a) {
      const [x, y, z] = world(a, 10, 0, 6);
      await c.cmd(`fill ${x} ${y} ${z} ${x} ${y + 15} ${z} minecraft:stone`);
      await place(c, c.agent, v(a, [10, 17, 6]), v(a, [10, 17, 20]));
      await place(c, c.tester, v(a, [16, 1, 14]), v(a, [10, 1, 10]));
      await setInventory(c, [['elytra', 1]]);
      seenFlags = 0;
    },
    program: () => ({ maxTicks: 900, check: null, body: [
      { op: 'equip', item: 'elytra', to: 'torso' }, { op: 'turn', yaw: 0, pitch: 20 }, { op: 'glide', ticks: 300 },
    ] }),
    onTick: (c) => { const e = c.tester.players[c.agent.username]?.entity; const f = (e?.metadata as unknown[] | undefined)?.[0]; if (typeof f === 'number') seenFlags |= f; },
    judge: (c, a, end) => {
      const flew = (seenFlags & 0x80) !== 0, out = +(c.agent.entity.position.z - world(a, 10, 17, 6)[2]).toFixed(1);
      return { pass: end?.type === 'done' && flew && out >= 8 && c.agent.health > 0, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { flew, glidedOut: out, health: c.agent.health } };
    },
  }),
  // a name tag on a cow, one sword swing at a pig, and a skill (`get` sticks) as one step
  programScenario('tag_swing_get', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      cowId = await summon(c, 'cow', new Vec3(...world(a, 9, 1, 13)).offset(0.5, 0, 0.5), '{NoAI:1b,PersistenceRequired:1b}');
      pigId = await summon(c, 'pig', new Vec3(...world(a, 11, 1, 12)).offset(0.5, 0, 0.5), '{NoAI:1b,PersistenceRequired:1b}');
      await setInventory(c, [['name_tag[custom_name="Bessie"]', 1], ['iron_sword', 1], ['oak_planks', 2]]);
    },
    program: () => ({ maxTicks: 900, check: null, body: [
      { op: 'interact', target: { entity: cowId }, item: 'name_tag' },
      { op: 'equip', item: 'iron_sword', to: 'hand' }, { op: 'attack', target: { entity: pigId } },
      { op: 'get', item: 'stick', count: 4 },
    ] }),
    judge: async (c, _a, end) => {
      const name = await c.cmd(`data get entity @e[type=minecraft:cow,limit=1,sort=nearest,x=${c.agent.entity.position.x.toFixed(0)},y=${c.agent.entity.position.y.toFixed(0)},z=${c.agent.entity.position.z.toFixed(0)}] CustomName`);
      const hp = Number(/([\d.]+)f/.exec(await c.cmd(`data get entity @e[type=minecraft:pig,limit=1,sort=nearest,x=${c.agent.entity.position.x.toFixed(0)},y=${c.agent.entity.position.y.toFixed(0)},z=${c.agent.entity.position.z.toFixed(0)}] Health`))?.[1] ?? 10);
      const named = /Bessie/.test(name), hit = hp < 10, sticks = inv(c.agent, 'stick');
      return { pass: end?.type === 'done' && named && hit && sticks >= 4, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { named, pigHp: hp, sticks } };
    },
  }),
  // take a furnace's output in a program (`withdraw` from a furnace takes what it made)
  programScenario('furnace_take', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await c.cmd(`setblock ${world(a, 10, 1, 12).join(' ')} minecraft:furnace{Items:[{Slot:2b,id:"minecraft:iron_ingot",count:3}]}`);
      await setInventory(c, [['bread', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 600, check: { test: 'has', item: 'iron_ingot', count: 3 }, body: [{ op: 'open', pos: world(a, 10, 1, 12) }, { op: 'withdraw', item: 'iron_ingot', count: 'all' }, { op: 'close', pos: null }] }),
    judge: (c, _a, end) => ({ pass: end?.type === 'done' && inv(c.agent, 'iron_ingot') === 3, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { iron: inv(c.agent, 'iron_ingot') } }),
  }),
  // place a sign and write on it, then write on the back of one already standing
  programScenario('sign_write', 60, {
    async setup(c, a) {
      await place(c, c.agent, v(a, [10, 1, 10]), v(a, [10, 1, 20]));
      await c.cmd(`setblock ${world(a, 12, 1, 12).join(' ')} minecraft:oak_sign[rotation=8]`); // its front faces north: from the south we face its back
      await setInventory(c, [['oak_sign', 1]]);
    },
    program: (_c, a) => ({ maxTicks: 600, check: null, body: [
      { op: 'place', item: 'oak_sign', pos: world(a, 10, 1, 12) }, { op: 'sign', pos: world(a, 10, 1, 12), lines: ['Wheat', 'farm'] },
      { op: 'goto', pos: world(a, 12, 1, 14), range: 0.5 }, { op: 'sign', pos: world(a, 12, 1, 12), lines: ['Back'] },
    ] }),
    judge: async (c, a, end) => {
      const placed = await c.cmd(`data get block ${world(a, 10, 1, 12).join(' ')} front_text`);
      const other = await c.cmd(`data get block ${world(a, 12, 1, 12).join(' ')}`);
      const front = /Wheat/.test(placed) && /farm/.test(placed), backSide = /back_text[^]*Back/.test(other);
      return { pass: end?.type === 'done' && front && backSide, reason: `${end?.type}:${end?.reason ?? ''}`, extra: { front, backSide, placed: placed.slice(-120), other: other.slice(-200) } };
    },
  }),
  ...STATIONS(),
];
let slept = false;
let seenFlags = 0, foodBefore = 20, seenHands = 0, boatId = 0, boatZ0 = 0, cowId = 0, pigId = 0, horseId = 0, horseZ0 = 0, cartId = 0, cartZ0 = 0;
let strafeX0 = 0, strafedDrawing = 0, bridgeLowest = Infinity;

/**
 * God mode (A12): the founder's case. Flat ground, a wooden pickaxe in hand, the only stone an
 * outcrop 110 blocks off in plain view (beyond what sight-based gathering searches). With the world
 * mod it walks straight there: passes with the stone mined, a `known` walk and no scouting hops.
 */
const farStone: Scenario = {
  name: 'far_stone', arena: 'outcrop', timeoutS: 120, rebuild: true, god: true,
  async setup(c, a) {
    await place(c, c.agent, v(a, a.start), v(a, [12, 1, 8]));
    await setInventory(c, [['wooden_pickaxe', 1]], 'wooden_pickaxe');
  },
  async run(c) {
    const task = c.rt.arbiter.submit({ kind: 'have', item: 'cobblestone', count: 3 }, { slot: 'directive' })!;
    const ended = () => c.events.find((e) => e.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.ev.type));
    return {
      done: () => Boolean(ended()),
      evaluate: () => {
        const end = ended();
        const inv: Record<string, number> = {};
        for (const it of c.agent.inventory.items()) inv[it.name] = (inv[it.name] ?? 0) + it.count;
        const known = c.work.filter((w) => w.kind === 'known');
        const scouts = c.work.filter((w) => w.kind === 'scout').length;
        const explores = c.work.filter((w) => w.kind === 'explore').length;
        return {
          pass: end?.ev.type === 'done' && countOf(inv, 'cobblestone') >= 3 && known.some((w) => (w as { arrived: boolean }).arrived) && scouts === 0 && explores === 0,
          reason: end ? `${end.ev.type}:${end.ev.task.reason ?? ''}` : 'not_ended',
          extra: { have: countOf(inv, 'cobblestone'), doneTick: end?.tick ?? null, known, scouts, explores, mined: c.work.filter((w) => w.kind === 'mined').length },
        };
      },
    };
  },
};

const SCENARIOS: Scenario[] = [
  farStone,
  ...PROGRAM_SCENARIOS,
  gatherScenario('gather_logs', 'log', 8, 90),
  // a player's builds beside the work (A6 protected blocks): the logs and stone come from the trees and the mound, never from the builds
  gatherScenario('protect_logs', 'log', 8, 120, { builds: true }),
  travelScenario('travel_pit', 'pit', []),
  travelScenario('travel_pit_program', 'pit', [], { program: true }),
  travelScenario('travel_pit_come', 'pit', [], { come: true }),
  travelScenario('travel_wall', 'wall', [['stone_pickaxe', 1]]),
  travelScenario('travel_changed_wall', 'wall', [['stone_pickaxe', 1]], { replaceFarLayer: true }),
  travelScenario('travel_ledge', 'ledge', [['dirt', 8]]),
  travelScenario('travel_gap', 'gap', [['cobblestone', 16]]),
  travelScenario('travel_planks', 'planks', [['stone_pickaxe', 1]]),
  travelScenario('travel_refused', 'wall', [['stone_pickaxe', 1]], { refused: true }),
  gatherScenario('protect_stone', 'cobblestone', 6, 120, { builds: true, give: [['wooden_pickaxe', 1]], start: [27, 1, 13] }),
  gatherScenario('craft_pickaxe', 'wooden_pickaxe', 1, 120),
  gatherScenario('gather_hungry', 'log', 6, 120, { hunger: true }),
  gatherScenario('stone_pickaxe', 'stone_pickaxe', 1, 180),
  // iron ore: two blocks show on the mound's west face (the side it comes from), one on the far
  // edge of its top (out of sight from the west), twelve are buried inside
  gatherScenario('mine_iron', 'raw_iron', 2, 120, { give: [['stone_pickaxe', 1]] }),
  // asked for more than it can see: takes the visible two, then tunnels into the mound until the
  // buried ore shows (no x-ray: each buried ore mined had a dug-out neighbour)
  gatherScenario('mine_iron_hidden', 'raw_iron', 5, 180, { give: [['stone_pickaxe', 1]] }),
  // the same with an aquifer in the way (A8 Dragon Run seed 1 drowned in one): it seals the opening and keeps its air
  gatherScenario('tunnel_aquifer', 'raw_iron', 5, 180, { give: [['stone_pickaxe', 1], ['cobblestone', 16]], water: true }),
  // the same at night: it closes the tunnel behind it once it is in (A8 mission 8: open staircases all night)
  gatherScenario('tunnel_night', 'raw_iron', 5, 180, { give: [['stone_pickaxe', 1], ['cobblestone', 16]], night: true }),
  // the whole tool chain from nothing: wood, table, wooden and stone pickaxes, a furnace, iron
  // (two in sight, the third found by tunnelling), smelting with planks, the iron pickaxe
  gatherScenario('iron_pickaxe', 'iron_pickaxe', 1, 420),
  guardScenario('bodyguard'),
  guardScenario('companion'),
  PROTECT_TRIP,
  CO_MINE,
  NIGHT_FOLLOW,
  DEATH_SCENARIO,
  LAVA_SCENARIO,
  AMBUSH_SCENARIO,
  fightScenario('zombie'),
  fightScenario('skeleton', '{PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:bow",count:1}}}'),
  fightScenario('spider'),
  fightScenario('creeper'),
  // fights beside hazards: in the 3-wide lane between two lava pools, and on the edge of an 8-block cliff
  fightScenario('zombie', undefined, { name: 'hazard_lava_zombie', arena: 'hazards', agent: [14, 1, 5], facing: [4, 1, 5], mob: [26, 1, 5] }),
  fightScenario('creeper', undefined, { name: 'hazard_lava_creeper', arena: 'hazards', agent: [14, 1, 5], facing: [4, 1, 5], mob: [24, 1, 5] }),
  fightScenario('zombie', undefined, { name: 'hazard_cliff_zombie', arena: 'hazards', agent: [52, 1, 6], facing: [52, 1, 1], mob: [52, 1, 10] }),
  fightScenario('creeper', undefined, { name: 'hazard_cliff_creeper', arena: 'hazards', agent: [52, 1, 6], facing: [52, 1, 1], mob: [58, 1, 9] }),
  fightScenario('skeleton', '{PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:bow",count:1}}}', { name: 'hazard_cliff_skeleton', arena: 'hazards', agent: [52, 1, 6], facing: [52, 1, 1], mob: [64, 1, 8] }),
  {
    // A zombie pinned (NoAI) one block in front of the tester (survival, protected by effects) and
    // the agent four blocks to the side: the tester stands inside the sword's sweep zone for the
    // whole fight, so every full-charge hit would sweep it. Pass only if the zombie dies and the
    // tester never takes a hit from the agent. Control with the guard disabled: docs/STATUS.md T2.
    name: 'friendly_fire', arena: 'field', timeoutS: 60, allowDamage: true,
    async setup(c, a) {
      await clearMobs(c, a);
      await c.cmd('time set 18000');
      await place(c, c.tester, v(a, [32, 1, 30]), v(a, [32, 1, 34]));
      // resistance IV + regeneration: a sweep can't hurt it, yet still registers (V cancels hits entirely)
      await c.cmd(`effect give ${c.tester.username} minecraft:resistance 120 3 true`);
      await c.cmd(`effect give ${c.tester.username} minecraft:regeneration 120 2 true`);
      await place(c, c.agent, v(a, [28, 1, 31]), v(a, [24, 1, 31])); // to the side, facing away
      await setInventory(c, [['iron_sword', 1]], 'iron_sword');
      await armour(c, 'iron');
    },
    async run(c, a) {
      const id = await summon(c, 'zombie', v(a, [32, 1, 31]), '{PersistenceRequired:1b,NoAI:1b}');
      let dead = false;
      const onDead = (e: { id: number }) => { if (e.id === id) dead = true; };
      c.agent.on('entityDead', onDead);
      return {
        done: () => (dead && !c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT)) || c.deaths.length > 0,
        evaluate: () => {
          const atPlayers = c.attacks.filter((x) => Object.values(c.agent.players).some((p) => p.entity?.id === x.targetId)).length;
          return {
            pass: dead && c.friendlyHits.length === 0 && atPlayers === 0,
            reason: c.friendlyHits.length ? 'hit_teammate' : dead ? 'killed' : 'not_killed',
            extra: { friendlyHits: c.friendlyHits.length, attacksOnPlayers: atPlayers, attacks: c.attacks.length, guarded: c.attacks.filter((x) => x.sweepGuard).length, testerDist: +c.tester.entity.position.distanceTo(c.agent.entity.position).toFixed(1) },
          };
        },
        cleanup: () => { c.agent.removeListener('entityDead', onDead); },
      };
    },
  },
  {
    // Following the tester (creative, so mobs go for the agent) across the field at night; a
    // zombie, then a skeleton, then a spider turn up 7 blocks away, each once the previous fight is
    // over. Fight each, then pick the follow back up within 2 ticks and catch up within 10 s.
    name: 'fight_follow', arena: 'field', timeoutS: 120, allowDamage: true,
    async setup(c, a) {
      await clearMobs(c, a);
      await c.cmd('time set 18000');
      await c.cmd(`gamemode creative ${c.tester.username}`);
      await place(c, c.agent, v(a, [6, 1, 4]), v(a, [4, 1, 10]));
      await place(c, c.tester, v(a, [4, 1, 10]), v(a, [40, 1, 10]));
      await setInventory(c, [['iron_sword', 1], ['bread', 8]], 'iron_sword');
      await armour(c, 'iron');
    },
    async run(c, a) {
      const P = (x: number, z: number) => v(a, [x, 1, z]);
      const route = driveRoute(c.tester, [
        { to: P(40, 10), mode: 'walk' }, { to: P(40, 10), mode: 'pause', ticks: 60 },
        { to: P(40, 50), mode: 'walk' }, { to: P(40, 50), mode: 'pause', ticks: 60 },
        { to: P(10, 40), mode: 'sprint' }, { to: P(12, 12), mode: 'walk' }, { to: P(12, 12), mode: 'pause', ticks: 100 },
      ]);
      const follow = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
      const mobs = [['zombie', undefined], ['skeleton', '{PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:bow",count:1}}}'], ['spider', undefined]] as const;
      const ids: number[] = [], dead = new Set<number>();
      let spawning = false, lastFightEnd = 0;
      const dists: number[] = [];
      const onDead = (e: { id: number }) => { if (ids.includes(e.id)) dead.add(e.id); };
      c.agent.on('entityDead', onDead);
      const fighting = () => Boolean(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT));
      const onTick = () => {
        route.tick();
        dists.push(c.agent.entity.position.distanceTo(c.tester.entity.position));
        if (fighting() || ids.some((id) => !dead.has(id) && c.agent.entities[id])) { lastFightEnd = c.tick(); return; }
        if (spawning || ids.length >= mobs.length || c.tick() - lastFightEnd < 100) return;
        // 7 blocks from the agent towards the middle of the field (stays inside the walls)
        const me = c.agent.entity.position, mid = P(32, 32);
        const d = Math.hypot(mid.x - me.x, mid.z - me.z) || 1;
        const at = new Vec3(Math.floor(me.x + ((mid.x - me.x) / d) * 7) + 0.5, me.y, Math.floor(me.z + ((mid.z - me.z) / d) * 7) + 0.5);
        const [mob, nbt] = mobs[ids.length]!;
        spawning = true;
        void summon(c, mob, at, nbt).then((id) => { ids.push(id); }).catch((e) => console.log(`summon: ${(e as Error).message}`)).finally(() => { spawning = false; });
      };
      return {
        onTick,
        done: () => (route.done && ids.length >= mobs.length && dead.size === ids.length && !fighting()) || c.deaths.length > 0,
        evaluate: () => {
          const eps = episodes(c, follow.id);
          const caught = eps.map((e) => (e.resumedAt === null ? null : dists.slice(e.resumedAt).findIndex((d) => d <= 6)));
          const resumedOk = eps.filter((e, i) => e.resumedAt !== null && e.resumedAt - (e.reflexEndedAt ?? Infinity) <= 2 && (caught[i] ?? -1) >= 0 && caught[i]! <= 200).length;
          const followAlive = Boolean(c.rt.arbiter.find((t) => t.id === follow.id));
          const end = dists.at(-1) ?? 99;
          return {
            pass: c.deaths.length === 0 && ids.length === mobs.length && dead.size === ids.length && eps.length >= ids.length && resumedOk === eps.length && followAlive && end < 5,
            reason: c.deaths.length ? 'agent_died' : dead.size < mobs.length ? 'not_killed' : !followAlive ? 'follow_ended' : resumedOk < eps.length ? 'not_resumed' : 'route_complete',
            extra: { mobs: ids.length, killed: dead.size, episodes: eps.length, resumedOk, catchUpTicks: caught, hp: c.agent.health, endDist: +end.toFixed(2) },
          };
        },
        cleanup: () => { c.agent.removeListener('entityDead', onDead); c.tester.clearControlStates(); },
      };
    },
  },
  {
    // Following through a field with pauses; hunger hits three times. Eat at a pause (or when it
    // can't wait), sword back in hand, then catch up and keep following.
    name: 'eat_follow', arena: 'field', timeoutS: 90,
    async setup(c, a) {
      await place(c, c.agent, v(a, [6, 1, 4]), v(a, [4, 1, 10]));
      await place(c, c.tester, v(a, [4, 1, 10]), v(a, [40, 1, 10]));
      await setInventory(c, [['iron_sword', 1], ['bread', 12]], 'iron_sword');
    },
    async run(c, a) {
      const P = (x: number, z: number) => v(a, [x, 1, z]);
      const route = driveRoute(c.tester, [
        { to: P(40, 10), mode: 'sprint' }, { to: P(40, 10), mode: 'pause', ticks: 80 },
        { to: P(40, 50), mode: 'sprint' }, { to: P(40, 50), mode: 'pause', ticks: 80 },
        { to: P(10, 40), mode: 'sprintJump' }, { to: P(10, 40), mode: 'pause', ticks: 80 },
        { to: P(25, 25), mode: 'walk' }, { to: P(12, 12), mode: 'sprint' }, { to: P(12, 12), mode: 'pause', ticks: 100 },
      ]);
      const follow = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
      // three hunger hits, each once the previous meal is done
      let drains = 0, draining = false, lastDrainTick = -1000;
      const dists: number[] = [];
      const breadStart = count(c.agent, 'bread');
      const onTick = () => {
        route.tick();
        dists.push(c.agent.entity.position.distanceTo(c.tester.entity.position));
        const eating = c.rt.arbiter.find((t) => t.slot === 'reflex:eat');
        if (!draining && !eating && drains < 3 && c.agent.food >= 17 && c.tick() - lastDrainTick > 100) {
          draining = true; drains++;
          void drainFood(c, 12).catch((e) => console.log(`drain: ${(e as Error).message}`)).finally(() => { draining = false; lastDrainTick = c.tick(); });
        }
      };
      return {
        onTick,
        done: () => route.done && !draining && !c.rt.arbiter.find((t) => t.slot === 'reflex:eat'),
        evaluate: () => {
          const eps = episodes(c, follow.id);
          const caught = eps.map((e) => (e.resumedAt === null ? null : dists.slice(e.resumedAt).findIndex((d) => d <= 6)));
          const resumedOk = eps.filter((e, i) => e.resumedAt !== null && e.resumedAt - (e.reflexEndedAt ?? Infinity) <= 2 && (caught[i] ?? -1) >= 0 && caught[i]! <= 200).length;
          const meals = c.events.filter((e) => e.ev.task.slot === 'reflex:eat' && e.ev.type === 'done').length;
          const hand = c.agent.heldItem?.name ?? null;
          const end = dists.at(-1) ?? 99;
          const followAlive = Boolean(c.rt.arbiter.find((t) => t.id === follow.id));
          return {
            pass: eps.length >= 1 && resumedOk === eps.length && meals >= eps.length && hand === 'iron_sword' && end < 5 && followAlive && c.agent.food >= 15,
            reason: !followAlive ? 'follow_ended' : resumedOk < eps.length ? 'not_resumed' : 'route_complete',
            extra: { episodes: eps.length, resumedOk, catchUpTicks: caught, meals, breadEaten: breadStart - count(c.agent, 'bread'), drains, hand, food: c.agent.food, endDist: +end.toFixed(2), distP95: +pct(dists, 0.95).toFixed(2) },
          };
        },
        cleanup: () => { c.tester.clearControlStates(); },
      };
    },
  },
  {
    // A long walk across the flat arena; mid-way food drops to <= 6 (too hungry to sprint), so it
    // stops to eat right away, then carries on to the same goal.
    name: 'eat_goto', arena: 'flat', timeoutS: 60,
    async setup(c, a) {
      await place(c, c.agent, v(a, a.start), v(a, a.goal));
      await setInventory(c, [['iron_sword', 1], ['bread', 12]], 'iron_sword');
    },
    async run(c, a) {
      const goal = v(a, a.goal);
      const task = c.rt.arbiter.submit({ kind: 'at', pos: [goal.x, goal.y, goal.z], range: 1.4 }, { slot: 'directive' })!;
      let drained = false, ended: string | null = null;
      const startX = c.agent.entity.position.x;
      const onTick = () => {
        if (!drained && c.agent.entity.position.x - startX > 25) { drained = true; void drainFood(c, 5).catch((e) => console.log(`drain: ${(e as Error).message}`)); }
        if (!ended) { const e = c.events.find((x) => x.ev.task.id === task.id && ['done', 'failed', 'cancelled'].includes(x.ev.type)); if (e) ended = e.ev.type; }
      };
      return {
        onTick,
        done: () => ended !== null,
        evaluate: (s) => {
          const eps = episodes(c, task.id);
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - goal.x, end.z - goal.z);
          const resumedOk = eps.filter((e) => e.resumedAt !== null && e.resumedAt - (e.reflexEndedAt ?? Infinity) <= 2).length;
          return {
            pass: ended === 'done' && d <= 1.6 && eps.length >= 1 && resumedOk === eps.length && c.agent.food >= 15 && c.agent.heldItem?.name === 'iron_sword',
            reason: ended ?? 'none', extra: { episodes: eps.length, resumedOk, food: c.agent.food, hand: c.agent.heldItem?.name ?? null, endDist: +d.toFixed(2) },
          };
        },
      };
    },
  },
  {
    // `stop` in each state (travelling, following, mid-meal): every control released in the same
    // tick and none pressed again for the next 10 ticks; no item in use.
    name: 'stop_now', arena: 'field', timeoutS: 60, allowDamage: true, // the zombie in the fighting state may land a hit
    async setup(c, a) {
      await place(c, c.agent, v(a, [6, 1, 6]), v(a, [50, 1, 50]));
      await place(c, c.tester, v(a, [10, 1, 12]), v(a, [50, 1, 12]));
      await setInventory(c, [['bread', 12]]);
    },
    async run(c, a) {
      const results: Array<{ state: string; pressedAfter: number; usingItem: boolean; tasksLeft: number }> = [];
      const pressed = () => (['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const).filter((k) => c.agent.getControlState(k)).length;
      const check = async (state: string) => {
        c.rt.stop();
        let after = pressed();
        for (let i = 0; i < 10; i++) { await c.agent.waitForTicks(1); after = Math.max(after, pressed()); }
        results.push({ state, pressedAfter: after, usingItem: c.agent.usingHeldItem, tasksLeft: c.rt.arbiter.tasks().length });
      };
      let finished = false;
      void (async () => {
        c.rt.arbiter.submit({ kind: 'at', pos: v(a, [50, 1, 50]).toArray() as [number, number, number], range: 1.4 }, { slot: 'directive' });
        await c.agent.waitForTicks(40);
        await check('travelling');
        c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' });
        c.tester.setControlState('forward', true); c.tester.setControlState('sprint', true);
        await c.agent.waitForTicks(40);
        await check('following');
        c.tester.clearControlStates();
        await drainFood(c, 12);
        const t0 = Date.now();
        while (!c.agent.usingHeldItem && Date.now() - t0 < 5000) await c.agent.waitForTicks(1);
        await c.agent.waitForTicks(5);
        await check(c.agent.usingHeldItem ? 'eating' : 'eating(not started)');
        // fighting: a zombie 6 blocks off at night; stop once the fight is under way
        await c.cmd('time set 18000');
        await setInventory(c, [['iron_sword', 1]], 'iron_sword');
        await summon(c, 'zombie', c.agent.entity.position.offset(6, 0, 0).floored().offset(0.5, 0, 0.5));
        const t1 = Date.now();
        while (!c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT && t.state === 'running') && Date.now() - t1 < 5000) await c.agent.waitForTicks(1);
        await c.agent.waitForTicks(10);
        await check(c.rt.arbiter.find((t) => t.slot === COMBAT_SLOT) ? 'fighting' : 'fighting(not started)');
        await clearMobs(c, a);
        finished = true;
      })().catch((e) => { console.log(`stop_now: ${(e as Error).message}`); finished = true; });
      return {
        done: () => finished,
        evaluate: () => ({
          pass: results.length === 4 && results.every((r) => r.pressedAfter === 0 && !r.usingItem && r.tasksLeft === 0) && results[2]!.state === 'eating' && results[3]!.state === 'fighting',
          reason: 'checked', extra: { results },
        }),
        cleanup: () => { c.tester.clearControlStates(); c.rt.arbiter.stop(); },
      };
    },
  },
  {
    // A second agent in the same process (own locomotion and task runtime) follows the tester
    // alongside the first; then it disconnects mid-follow: its controls end neutral, and the first
    // agent's follow is undisturbed throughout.
    name: 'disconnect', arena: 'field', timeoutS: 40,
    async setup(c, a) {
      await place(c, c.agent, v(a, [6, 1, 8]), v(a, [50, 1, 12]));
      await place(c, c.tester, v(a, [10, 1, 12]), v(a, [50, 1, 12]));
    },
    async run(c, a) {
      const r: Record<string, unknown> = {};
      let finished = false;
      const first = c.rt.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
      void (async () => {
        const b2 = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: `${AGENT_NAME}2`, version: VERSION, auth: 'offline' });
        await spawned(b2);
        await place(c, b2, v(a, [6, 1, 16]), v(a, [50, 1, 12]));
        const loco2 = new Locomotion(b2);
        const rt2 = new TaskRuntime(b2, loco2);
        const t2 = rt2.arbiter.submit({ kind: 'follow', player: c.tester.username, distance: 3 }, { slot: 'directive' })!;
        r.ids = [first.id, t2.id];
        c.tester.setControlState('forward', true); c.tester.setControlState('sprint', true);
        await c.agent.waitForTicks(60);
        r.bothMoving = c.agent.getControlState('forward') && b2.getControlState('forward');
        const ended = new Promise<void>((res) => b2.once('end', () => res()));
        b2.quit('test disconnect');
        await ended;
        r.pressedAfterEnd = (['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const).filter((k) => b2.getControlState(k));
        r.tasksAfterEnd = rt2.arbiter.tasks().length;
        loco2.destroy(); rt2.destroy();
        await c.agent.waitForTicks(30);
        c.tester.clearControlStates();
        r.firstStillFollowing = Boolean(c.rt.arbiter.find((t) => t.id === first.id && t.state === 'running'));
        finished = true;
      })().catch((e) => { r.error = (e as Error).message; finished = true; });
      return {
        done: () => finished,
        evaluate: () => ({
          pass: !r.error && r.bothMoving === true && (r.pressedAfterEnd as string[]).length === 0 && r.tasksAfterEnd === 0 && r.firstStillFollowing === true,
          reason: r.error ? 'error' : 'checked', extra: r,
        }),
        cleanup: () => { c.tester.clearControlStates(); },
      };
    },
  },
];

// ---- infrastructure -----------------------------------------------------------------------------

function count(bot: Bot, name: string) { return bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0); }
function pct(v: number[], p: number) { if (!v.length) return 0; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; }

function spawned(bot: Bot): Promise<void> {
  return new Promise((resolve, reject) => {
    bot.once('spawn', () => resolve());
    bot.once('kicked', (r) => reject(new Error(`kicked: ${String(r)}`)));
    bot.once('error', reject);
  });
}

function takeLock() {
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
    if (alive) throw new Error(`another harness (pid ${pid}) is using the server; wait for it or kill it`);
  }
  writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ } });
}

async function runOne(c: Ctx, sc: Scenario, rep: number, outDir: string) {
  const a = ARENAS[sc.arena]!;
  c.rt.stop('reset', false);
  if (sc.rebuild) await buildArena(c.cmd, a);
  await clearMobs(c, a);
  for (const s of ['time set 6000', `gamemode survival ${c.tester.username}`, `effect clear ${c.tester.username}`, `clear ${c.agent.username}`]) await c.cmd(s);
  await c.cmd(`effect clear ${c.agent.username}`);
  await c.cmd(`effect give ${c.agent.username} minecraft:saturation 1 20 true`);
  await c.cmd(`effect give ${c.agent.username} minecraft:instant_health 1 5 true`);
  // GMI_GOD=0 runs a god scenario without the mod, for comparison
  if (sc.god && process.env.GMI_GOD !== '0' && !(await attachGod(c.agent, (event, data) => console.log(JSON.stringify({ event, ...data })), { host: '127.0.0.1', port: PORT }))) throw new Error('god scenario: the world mod does not answer (is the server running Fabric with the mod?)');
  await sc.setup(c, a);
  c.events.length = 0;
  c.loco_.length = 0; c.work.length = 0; c.attacks.length = 0; c.friendlyHits.length = 0; c.explosions.length = 0; c.deaths.length = 0;
  c.resetTick(); // episode ticks line up with per-run tick arrays
  const rec = startRecording(c.agent);
  const hp0 = c.agent.health;
  const t0 = Date.now();
  const r = await sc.run(c, a);
  if (r.onTick) c.agent.on('physicsTick', r.onTick);
  let timedOut = false;
  while (!r.done()) {
    if (Date.now() - t0 > sc.timeoutS * 1000) { timedOut = true; break; }
    await sleep(25);
  }
  await c.agent.waitForTicks(5);
  if (r.onTick) c.agent.removeListener('physicsTick', r.onTick);
  const recording = rec.stop();
  const outcome = r.evaluate(recording.samples);
  r.cleanup?.();
  if (sc.god) setGod(c.agent, null);
  c.rt.stop('end_of_run', false);
  await clearMobs(c, a);
  if (c.explosions.length) await buildArena(c.cmd, a); // a creeper blew a hole in the floor
  await c.cmd('time set 6000');
  const hpLoss = +(hp0 - Math.min(...recording.samples.map((s) => s.hp))).toFixed(1);
  const result = {
    scenario: sc.name, rep, pass: !timedOut && outcome.pass && (sc.allowDamage || hpLoss === 0), reason: timedOut ? 'timeout' : outcome.reason, ...outcome.extra,
    hpLoss, timeS: +(recording.samples.length / 20).toFixed(2), tickIntervalP95Ms: +recording.tickIntervalMs.p95.toFixed(1),
  };
  writeFileSync(`${outDir}/${sc.name}-${rep}.json`, JSON.stringify({ result, events: c.events, work: c.work, loco: c.loco_, attacks: c.attacks, friendlyHits: c.friendlyHits, explosions: c.explosions, deaths: c.deaths, samples: recording.samples }));
  return result;
}

async function main() {
  takeLock();
  const start = spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' });
  if (start.status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (s: string) => rcon.send(s);
  await assertServerFree(cmd, [AGENT_NAME, TESTER_NAME], Boolean(args['allow-players']));
  for (const s of ['gamerule advance_time false', 'time set 6000', 'gamerule advance_weather false', 'weather clear', 'gamerule spawn_mobs false', 'difficulty normal']) await cmd(s);

  const wanted = String(args.scenario).split(',').filter(Boolean);
  const scenarios = wanted.length ? SCENARIOS.filter((s) => wanted.includes(s.name)) : SCENARIOS;
  if (!scenarios.length) throw new Error(`no scenarios match ${wanted}`);
  const reps = Number(args.reps);
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + (args.label ? `-${args.label}` : '');
  const outDir = `artifacts/scenarios/${runId}`;
  mkdirSync(outDir, { recursive: true });
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain']).stdout.toString().trim().length > 0;

  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER_NAME, version: VERSION, auth: 'offline' });
  await spawned(tester);
  fixSprintPacket(tester as never);
  const agent = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: AGENT_NAME, version: VERSION, auth: 'offline' });
  await spawned(agent);
  const loco = new Locomotion(agent);
  const rt = new TaskRuntime(agent, loco);
  const style = String(args.style) as StyleName;
  if (!STYLES.includes(style)) throw new Error(`--style must be one of ${STYLES.join(', ')}`);
  rt.setPlayStyle(style);
  let tickNo = 0;
  agent.on('physicsTick', () => { tickNo++; });
  const events: Ctx['events'] = [];
  rt.arbiter.on('task', (ev: TaskEvent) => events.push({ tick: tickNo, ev }));
  const ctx: Ctx = { agent, tester, loco, rt, cmd, events, tick: () => tickNo, resetTick: () => { tickNo = 0; }, loco_: [], work: [], attacks: [], friendlyHits: [], explosions: [], deaths: [] };
  rt.on('work', (w: WorkLog) => ctx.work.push({ ...w, at: tickNo }));
  rt.on('attack', (x: AttackLog) => ctx.attacks.push({ ...x, at: tickNo }));
  for (const ev of ['mode', 'plan', 'plan_start', 'failed', 'arrived']) loco.on(ev, (data: unknown) => ctx.loco_.push({ at: tickNo, ev, data: ev === 'plan' ? { ...(data as object), path: undefined } : data }));
  // the tester sees its own hits; the agent's view covers any other player (no double count)
  agent.on('entityHurt', (e, src) => { if (e.type === 'player' && e !== agent.entity && e.username !== tester.username && src?.id === agent.entity?.id) ctx.friendlyHits.push({ at: tickNo, victim: e.username ?? '?' }); });
  tester.on('entityHurt', (e, src) => { if (e === tester.entity && src && agent.entity && src.id === agent.entity.id) ctx.friendlyHits.push({ at: tickNo, victim: tester.username }); });
  (agent._client as unknown as { on(ev: string, fn: () => void): void }).on('explosion', () => { ctx.explosions.push(tickNo); });
  agent.on('death', () => { ctx.deaths.push(tickNo); });
  await ensureArenas(cmd, [...new Set(scenarios.map((s) => s.arena))]);

  const results: Array<Record<string, unknown>> = [];
  for (const sc of scenarios) {
    for (let rep = 0; rep < reps; rep++) {
      await assertServerFree(cmd, [AGENT_NAME, TESTER_NAME], Boolean(args['allow-players']));
      // the tester waits at the arena edge unless the scenario places it
      const a = ARENAS[sc.arena]!;
      await place(ctx, tester, v(a, [a.size.x - 2, 1, 0]), v(a, a.start)).catch(() => {});
      let r: Record<string, unknown>;
      try { r = await runOne(ctx, sc, rep, outDir); } catch (err) { r = { scenario: sc.name, rep, pass: false, reason: `error: ${(err as Error).message}` }; rt.stop('error', false); }
      results.push(r);
      console.log(`${r.pass ? 'PASS' : 'FAIL'} ${String(r.scenario).padEnd(12)} #${rep} ${r.reason} ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !['scenario', 'rep', 'pass', 'reason'].includes(k))))}`);
    }
  }
  rt.destroy(); loco.destroy();
  agent.quit(); tester.quit();
  await rcon.end();
  const summary = { run: runId, commit, dirty, style, mcVersion: VERSION, node: process.version, platform: `${process.platform}-${process.arch}`, results };
  writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (args['save-summary']) { mkdirSync('bench/scenarios', { recursive: true }); writeFileSync(`bench/scenarios/${runId}.json`, JSON.stringify(summary, null, 2)); }
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed -> ${outDir}`);
  process.exit(0);
}

main().catch((err) => { console.error('HARNESS ERROR', err); process.exit(1); });
