/**
 * General behaviour scenario harness (A0): the movement harness's setup (disposable server, arenas,
 * a scripted Tester player) plus controlled inventory, armour, hunger, summoned mobs and time of day,
 * with pass/fail predicates over task events and tick samples. Same artifact format as the
 * movement harness: artifacts/scenarios/<run>/<scenario>-<rep>.json and summary.json;
 * --save-summary also writes bench/scenarios/<run>.json (committed).
 *
 *   npm run scenarios -- [--scenario eat_follow,eat_goto,stop_now,fight_zombie,friendly_fire] [--reps 3] [--save-summary]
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
import { TaskRuntime } from '../../adapter/src/tasks/runtime.ts';
import type { TaskEvent } from '../../adapter/src/tasks/arbiter.ts';
import { SLOT as COMBAT_SLOT, type AttackLog } from '../../adapter/src/tasks/combat.ts';
import { ARENAS, ensureArenas, world, type Arena } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11';
const AGENT_NAME = 'Sol_Bench';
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
  },
});

interface Ctx {
  agent: Bot; tester: Bot; loco: Locomotion; rt: TaskRuntime; cmd: (c: string) => Promise<string>; events: Array<{ tick: number; ev: TaskEvent }>; tick: () => number; resetTick: () => void;
  /** melee hits the agent sent, hits players took from the agent, explosions seen, agent deaths (reset per run) */
  attacks: Array<AttackLog & { at: number }>; friendlyHits: Array<{ at: number; victim: string }>; explosions: number[]; deaths: number[];
}
interface Outcome { pass: boolean; reason: string; extra?: Record<string, unknown> }
interface Running { done: () => boolean; evaluate: (s: TickSample[]) => Outcome; onTick?: () => void; cleanup?: () => void }
interface Scenario { name: string; arena: string; timeoutS: number; /** damage is part of the scenario (fights): pass doesn't require 0 hp lost */ allowDamage?: boolean; setup: (c: Ctx, a: Arena) => Promise<void>; run: (c: Ctx, a: Arena) => Promise<Running> }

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
function fightScenario(mob: string, nbt?: string): Scenario {
  let mobId = -1;
  return {
    name: `fight_${mob}`, arena: 'field', timeoutS: 60, allowDamage: true,
    async setup(c, a) {
      await clearMobs(c, a);
      await c.cmd('time set 18000');
      await c.cmd(`gamemode creative ${c.tester.username}`);
      await place(c, c.agent, v(a, [26, 1, 22]), v(a, [20, 1, 14])); // facing away: the mob turns up behind it
      await setInventory(c, [['iron_sword', 1], ['bread', 8]], 'iron_sword');
      await armour(c, 'iron');
    },
    async run(c, a) {
      mobId = await summon(c, mob, v(a, [32, 1, 30]), nbt);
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
        evaluate: () => {
          const killed = deadTick !== null;
          const engaged = c.events.find((x) => x.ev.task.slot === COMBAT_SLOT && x.ev.type === 'started');
          return {
            pass: killed && c.deaths.length === 0 && c.explosions.length === 0 && c.friendlyHits.length === 0,
            reason: c.deaths.length ? 'agent_died' : c.explosions.length ? 'exploded' : killed ? 'killed' : 'not_killed',
            extra: {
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

/** An interruption episode: a reflex task suspended `victim`; did the victim resume afterwards? */
function episodes(c: Ctx, victimId: string) {
  const out: Array<{ suspendedAt: number; by: string; reflexEndedAt: number | null; resumedAt: number | null }> = [];
  for (const { tick, ev } of c.events) {
    if (ev.type === 'suspended' && ev.task.id === victimId) out.push({ suspendedAt: tick, by: ev.by ?? '?', reflexEndedAt: null, resumedAt: null });
    const cur = out.at(-1);
    if (!cur) continue;
    if (ev.task.id === cur.by && ['done', 'failed', 'cancelled'].includes(ev.type) && cur.reflexEndedAt === null) cur.reflexEndedAt = tick;
    if (ev.type === 'resumed' && ev.task.id === victimId && cur.resumedAt === null) cur.resumedAt = tick;
  }
  return out;
}

const SCENARIOS: Scenario[] = [
  fightScenario('zombie'),
  fightScenario('skeleton', '{PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:bow",count:1}}}'),
  fightScenario('spider'),
  fightScenario('creeper'),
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
  await clearMobs(c, a);
  for (const s of ['time set 6000', `gamemode survival ${c.tester.username}`, `effect clear ${c.tester.username}`, `clear ${c.agent.username}`]) await c.cmd(s);
  await c.cmd(`effect clear ${c.agent.username}`);
  await c.cmd(`effect give ${c.agent.username} minecraft:saturation 1 20 true`);
  await c.cmd(`effect give ${c.agent.username} minecraft:instant_health 1 5 true`);
  await sc.setup(c, a);
  c.events.length = 0;
  c.attacks.length = 0; c.friendlyHits.length = 0; c.explosions.length = 0; c.deaths.length = 0;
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
  c.rt.stop('end_of_run', false);
  await clearMobs(c, a);
  await c.cmd('time set 6000');
  const hpLoss = +(hp0 - Math.min(...recording.samples.map((s) => s.hp))).toFixed(1);
  const result = {
    scenario: sc.name, rep, pass: !timedOut && outcome.pass && (sc.allowDamage || hpLoss === 0), reason: timedOut ? 'timeout' : outcome.reason, ...outcome.extra,
    hpLoss, timeS: +(recording.samples.length / 20).toFixed(2), tickIntervalP95Ms: +recording.tickIntervalMs.p95.toFixed(1),
  };
  writeFileSync(`${outDir}/${sc.name}-${rep}.json`, JSON.stringify({ result, events: c.events, attacks: c.attacks, friendlyHits: c.friendlyHits, explosions: c.explosions, deaths: c.deaths, samples: recording.samples }));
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
  let tickNo = 0;
  agent.on('physicsTick', () => { tickNo++; });
  const events: Ctx['events'] = [];
  rt.arbiter.on('task', (ev: TaskEvent) => events.push({ tick: tickNo, ev }));
  const ctx: Ctx = { agent, tester, loco, rt, cmd, events, tick: () => tickNo, resetTick: () => { tickNo = 0; }, attacks: [], friendlyHits: [], explosions: [], deaths: [] };
  rt.on('attack', (x: AttackLog) => ctx.attacks.push({ ...x, at: tickNo }));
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
  const summary = { run: runId, commit, dirty, mcVersion: VERSION, node: process.version, platform: `${process.platform}-${process.arch}`, results };
  writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (args['save-summary']) { mkdirSync('bench/scenarios', { recursive: true }); writeFileSync(`bench/scenarios/${runId}.json`, JSON.stringify(summary, null, 2)); }
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed -> ${outDir}`);
  process.exit(0);
}

main().catch((err) => { console.error('HARNESS ERROR', err); process.exit(1); });
