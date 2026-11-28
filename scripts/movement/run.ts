/**
 * Movement scenario harness. Runs reproducible locomotion scenarios against the disposable local
 * server for one or more implementations and writes raw traces + metrics.
 *
 *   npx tsx scripts/movement/run.ts [--impl ours,baseline] [--scenario flat,forest] [--reps 3]
 *
 * Raw traces: artifacts/movement/<run>/...json (gitignored). Summary: artifacts/movement/<run>/summary.json
 * and printed table. Use --save-summary to also write bench/movement/<run>.json (committed).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { Locomotion } from '../../adapter/src/locomotion/controller.ts';
import { BaselineLocomotion } from '../../adapter/src/locomotion/baseline.ts';
import { computeMetrics, type MovementMetrics } from '../../adapter/src/locomotion/metrics.ts';
import { startRecording, type TickSample } from '../../adapter/src/locomotion/telemetry.ts';
import { yawTo } from '../../adapter/src/locomotion/motion.ts';
import { fixSprintPacket, patchSwimming } from '../../adapter/src/locomotion/physics-fix.ts';
import { ARENAS, UNDERGROUND_DOORS, UNDERGROUND_LANES, buildArena, ensureArenas, fillCommands, world, type Arena } from './arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11';
// distinct from the playtest bot (GMI_Alpha) so a test run can never kick it
const AGENT_NAME = 'GMI_Bench';
const TESTER_NAME = 'Tester';
const PORT = Number(process.env.MC_PORT ?? 25565);
type Impl = 'ours' | 'baseline';
type Mover = Locomotion | BaselineLocomotion;

const { values: args } = parseArgs({
  options: {
    impl: { type: 'string', default: 'ours,baseline' },
    scenario: { type: 'string', default: '' },
    reps: { type: 'string', default: '1' },
    'save-summary': { type: 'boolean', default: false },
    label: { type: 'string', default: '' },
    'allow-players': { type: 'boolean', default: false },
  },
});

interface Ctx { rcon: Rcon; agent: Bot; tester: Bot; mover: Mover; impl: Impl; cmd: (c: string) => Promise<string> }
interface Outcome { pass: boolean; reason: string; extra?: Record<string, unknown> }
interface Scenario {
  name: string;
  arena: string;
  timeoutS: number;
  setup?: (c: Ctx, a: Arena) => Promise<void>;
  /** Begin the movement; returns a predicate for "done" and evaluation. */
  run: (c: Ctx, a: Arena) => Promise<{ done: () => boolean; evaluate: (samples: TickSample[]) => Outcome; onTick?: () => void; cleanup?: () => void }>;
}

const v = (a: Arena, p: [number, number, number]) => new Vec3(...world(a, p[0] + 0.5, p[1], p[2] + 0.5));

function gotoScenario(name: string, arena: string, timeoutS: number, opts: { startYawToward?: boolean } = {}): Scenario {
  return {
    name, arena, timeoutS,
    async setup(c, a) { await place(c, c.agent.username, v(a, a.start), opts.startYawToward === false ? v(a, [a.start[0] - 10, a.start[1], a.start[2]]) : v(a, a.goal)); },
    async run(c, a) {
      const goal = v(a, a.goal);
      let state: string = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      c.mover.goTo(goal, { range: 1 });
      return {
        done: () => state !== 'moving',
        evaluate: (s) => {
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - goal.x, end.z - goal.z);
          return { pass: state === 'arrived' && d <= 1.6 && Math.abs(end.y - goal.y) < 1.5, reason: state, extra: { endDist: +d.toFixed(2) } };
        },
      };
    },
  };
}

/**
 * Cliff over water, going to a spot in the pool (as when following someone who jumped in): dive
 * when the water is deep and wide enough (fastest, no damage), otherwise climb down the stairs.
 */
function cliffScenario(name: string, z: number, expectDive: boolean): Scenario {
  return {
    name, arena: 'cliff', timeoutS: 45,
    async setup(c, a) { await place(c, c.agent.username, v(a, [5, 13, z]), v(a, [15, 0, z])); },
    async run(c, a) {
      const goal = v(a, [15, 0, z]);
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      c.mover.goTo(goal, { range: 1 });
      return {
        done: () => state !== 'moving',
        evaluate: (s: TickSample[]): Outcome => {
          // longest uninterrupted fall (airborne, out of water)
          let peak = s[0]!.y, maxFall = 0;
          for (const t of s) { if (t.onGround || t.inWater) { maxFall = Math.max(maxFall, peak - t.y); peak = t.y; } else peak = Math.max(peak, t.y); }
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - goal.x, end.z - goal.z);
          const dived = maxFall >= 8;
          return { pass: state === 'arrived' && d <= 1.6 && dived === expectDive, reason: state, extra: { maxFall: +maxFall.toFixed(1), dived, endDist: +d.toFixed(2) } };
        },
      };
    },
  };
}

/**
 * Underground and interior lanes (A1 P0): come-here and follow through a 1x2 tunnel, mined stairs,
 * closed doors, ladders and an uneven cave. Doors are closed again before every run.
 */
function undergroundScenarios(): Scenario[] {
  const out: Scenario[] = [];
  for (const [lane, L] of Object.entries(UNDERGROUND_LANES)) {
    const restoreDoors = async (c: Ctx, a: Arena) => { if (lane === 'door') for (const cmd of fillCommands(a, UNDERGROUND_DOORS)) await c.cmd(cmd); };
    const first = L.waypoints[0] ?? L.goal;
    out.push({
      name: `under_${lane}`, arena: 'underground', timeoutS: 60,
      async setup(c, a) { await restoreDoors(c, a); await place(c, c.agent.username, v(a, L.start), v(a, first)); },
      async run(c, a) {
        const goal = v(a, L.goal);
        let state = 'moving';
        c.mover.once('arrived', () => { state = 'arrived'; });
        c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
        c.mover.goTo(goal, { range: 1 });
        return {
          done: () => state !== 'moving',
          evaluate: (s: TickSample[]): Outcome => {
            const end = s.at(-1)!;
            const d = Math.hypot(end.x - goal.x, end.z - goal.z);
            return { pass: state === 'arrived' && d <= 1.6 && Math.abs(end.y - goal.y) < 1.5, reason: state, extra: { endDist: +d.toFixed(2), endDy: +(end.y - goal.y).toFixed(2) } };
          },
        };
      },
    });
    const ahead: [number, number, number] = lane === 'cave' ? [4, L.start[1], L.start[2]] : [5, L.start[1], L.start[2]];
    out.push({
      name: `follow_${lane}`, arena: 'underground', timeoutS: 90,
      async setup(c, a) {
        await restoreDoors(c, a);
        (c.tester.pathfinder.movements as unknown as { canOpenDoors: boolean }).canOpenDoors = true; // a player opens doors
        await place(c, c.tester.username, v(a, ahead), v(a, first));
        await place(c, c.agent.username, v(a, L.start), v(a, first));
      },
      async run(c, a) {
        const mode: Leg['mode'] = lane === 'door' || lane === 'ladder' ? 'walk' : 'sprint';
        const legs: Leg[] = [...L.waypoints, L.goal].map((w) => ({ to: v(a, w), mode }));
        legs.push({ to: v(a, L.goal), mode: 'pause', ticks: 60 });
        if (lane !== 'door') return followRun(c, a, { legs, drive: () => {} });
        // stock pathfinder can't open doors: walk the straight corridor and click doors on the way
        let readyAt = 0, t = 0;
        const openAhead = () => {
          if (++t < readyAt) return;
          const p = c.tester.entity.position;
          for (let dx = 0; dx <= 2; dx++) {
            const b = c.tester.blockAt(p.offset(dx, 0, 0).floored());
            if (b && b.name.endsWith('_door') && !(b.getProperties() as { open?: boolean }).open) { void c.tester.activateBlock(b).catch(() => {}); readyAt = t + 10; return; }
          }
        };
        return followRun(c, a, { legs, onTick: openAhead });
      },
    });
  }
  return out;
}

const SCENARIOS: Scenario[] = [
  gotoScenario('flat', 'flat', 40),
  {
    // founder playtest: they ran off a cliff into deep water; a player following dives after them
    name: 'follow_dive', arena: 'cliff', timeoutS: 40,
    async setup(c, a) {
      await place(c, c.tester.username, v(a, [6, 13, 10]), v(a, [15, 13, 10]));
      await place(c, c.agent.username, v(a, [3, 13, 10]), v(a, [15, 13, 10]));
    },
    async run(c, a) {
      const P = (x: number, z: number) => new Vec3(...world(a, x + 0.5, 0, z + 0.5));
      const base = await followRun(c, a, { legs: [{ to: P(13, 10), mode: 'sprint' }, { to: P(13, 10), mode: 'pause', ticks: 140 }] });
      return {
        ...base,
        evaluate: (s: TickSample[]): Outcome => {
          const o = base.evaluate(s);
          let peak = s[0]!.y, maxFall = 0;
          for (const t of s) { if (t.onGround || t.inWater) { maxFall = Math.max(maxFall, peak - t.y); peak = t.y; } else peak = Math.max(peak, t.y); }
          const end = (o.extra as { endDist?: number } | undefined)?.endDist ?? 99;
          return { pass: maxFall >= 8 && end < 4.5, reason: o.reason, extra: { ...o.extra, maxFall: +maxFall.toFixed(1) } };
        },
      };
    },
  },
  cliffScenario('cliff_dive', 10, true),
  cliffScenario('cliff_shallow', 18, false),
  gotoScenario('turnaround', 'flat', 40, { startYawToward: false }),
  gotoScenario('diagonal', 'field', 40),
  gotoScenario('corridor', 'corridor', 60),
  gotoScenario('forest', 'forest', 60),
  gotoScenario('hills', 'hills', 60),
  gotoScenario('obstacles', 'obstacles', 60),
  gotoScenario('water', 'water', 60),
  gotoScenario('gaps', 'gaps', 60),
  gotoScenario('hazards', 'hazards', 60),
  {
    // vanilla: no sprinting at food <= 6. Drain food with Hunger, then cross the flat lane.
    name: 'hungry', arena: 'flat', timeoutS: 50,
    async setup(c, a) {
      await place(c, c.agent.username, v(a, a.start), v(a, a.goal));
      await c.cmd(`effect clear ${c.agent.username}`);
      await c.cmd(`effect give ${c.agent.username} minecraft:hunger 60 250 true`);
      const t0 = Date.now();
      while (c.agent.food > 6 && Date.now() - t0 < 30000) { c.agent.setControlState('jump', true); await sleep(100); }
      c.agent.setControlState('jump', false);
      await c.cmd(`effect clear ${c.agent.username}`);
      await settle(c.agent, v(a, a.start));
      if (c.agent.food > 6) throw new Error(`could not drain food (food ${c.agent.food})`);
    },
    async run(c, a) {
      const goal = v(a, a.goal);
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      c.mover.goTo(goal, { range: 1 });
      return {
        done: () => state !== 'moving',
        evaluate: (s) => {
          const sprintTicks = s.filter((x) => x.ctl & 32).length;
          const end = s.at(-1)!;
          return { pass: state === 'arrived' && sprintTicks === 0 && Math.hypot(end.x - goal.x, end.z - goal.z) < 1.6, reason: state, extra: { food: c.agent.food, sprintTicks } };
        },
      };
    },
  },
  {
    name: 'approach', arena: 'field', timeoutS: 30,
    async setup(c, a) {
      await place(c, c.tester.username, v(a, [44, 1, 40]), v(a, [4, 1, 4]));
      await place(c, c.agent.username, v(a, [8, 1, 8]), v(a, [8, 1, 0]));
    },
    async run(c) {
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      const t = c.tester.entity;
      const ent = c.agent.players[c.tester.username]?.entity ?? null;
      if (!ent) throw new Error('agent cannot see tester');
      if (c.mover instanceof Locomotion) c.mover.approach(ent, { distance: 2.6 }); else c.mover.approach(ent, { distance: 2 });
      return {
        done: () => state !== 'moving',
        evaluate: (s) => {
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - t.position.x, end.z - t.position.z);
          const faceErr = Math.abs(((yawTo(end.x, end.z, t.position.x, t.position.z) - (end.sentYaw ?? end.yaw) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180 / Math.PI;
          return { pass: state === 'arrived' && d >= 1.5 && d <= 3.5, reason: state, extra: { endDist: +d.toFixed(2), faceErrDeg: +faceErr.toFixed(1) } };
        },
      };
    },
  },
  {
    name: 'follow_field', arena: 'field', timeoutS: 75,
    async setup(c, a) {
      await place(c, c.tester.username, v(a, [10, 1, 10]), v(a, [40, 1, 10]));
      await place(c, c.agent.username, v(a, [6, 1, 6]), v(a, [10, 1, 10]));
    },
    async run(c, a) { return followRun(c, a, fieldRoute(a)); },
  },
  {
    name: 'follow_forest', arena: 'forest', timeoutS: 75,
    async setup(c, a) {
      await place(c, c.tester.username, v(a, [6, 1, 15]), v(a, [97, 1, 15]));
      await place(c, c.agent.username, v(a, [2, 1, 15]), v(a, [97, 1, 15]));
    },
    async run(c, a) { return followRun(c, a, forestRoute(c, a)); },
  },
  {
    name: 'follow_swim', arena: 'pool', timeoutS: 90,
    async setup(c, a) {
      await rebuild(c, a); // clean water every run
      patchSwimming(c.tester.physics as never);
      await c.cmd(`effect give ${c.tester.username} minecraft:water_breathing 120 0 true`); // only the agent must manage air
      await c.cmd(`effect give ${c.tester.username} minecraft:saturation 1 20 true`);
      await place(c, c.tester.username, v(a, [3, 1, 12]), v(a, [20, 1, 12]));
      await place(c, c.agent.username, v(a, [1, 1, 12]), v(a, [20, 1, 12]));
    },
    async run(c, a) { return swimFollowRun(c, a); },
  },
  {
    // idle deep under the roof, no task: the breath reflex must use the sealed pocket above
    // (straight up, 9 blocks) rather than swim out to the open water past the roof edge
    name: 'breath_pocket', arena: 'pool', timeoutS: 40,
    async setup(c, a) { await rebuild(c, a); await place(c, c.agent.username, v(a, [23, -9, 6]), v(a, [23, -9, 12])); }, // on the pool floor
    async run(c, a) {
      const pocket = v(a, [23, 0, 6]);
      let firstBreath: Vec3 | null = null, minOxygen = 20, refilled = false, ticks = 0, dryTicksAtPocket = 0;
      const onTick = () => {
        ticks++;
        const e = c.agent.entity;
        minOxygen = Math.min(minOxygen, c.agent.oxygenLevel ?? 20);
        const eye = c.agent.blockAt(e.position.offset(0, 1.62, 0));
        const dry = !!eye && eye.name !== 'water';
        if (dry && !firstBreath && minOxygen < 20) firstBreath = e.position.clone();
        if (dry && Math.hypot(e.position.x - pocket.x, e.position.z - pocket.z) < 1.2) dryTicksAtPocket++;
        if (minOxygen < 15 && (c.agent.oxygenLevel ?? 0) >= 19) refilled = true;
      };
      return {
        onTick,
        done: () => refilled || ticks > 700,
        evaluate: (): Outcome => {
          const fb = firstBreath as Vec3 | null;
          const atPocket = !!fb && Math.hypot(fb.x - pocket.x, fb.z - pocket.z) < 1.2;
          return { pass: refilled && atPocket && minOxygen >= 1, reason: refilled ? 'refilled' : 'no_refill',
            extra: { minOxygen, atPocket, dryTicksAtPocket, firstBreath: fb ? fb.toArray().map((n) => +n.toFixed(1)) : null } };
        },
      };
    },
  },
  {
    name: 'blocked', arena: 'blocked', timeoutS: 50,
    async setup(c, a) {
      await rebuild(c, a);
      await place(c, c.agent.username, v(a, a.start), v(a, a.goal));
    },
    async run(c, a) {
      const goal = v(a, a.goal);
      let state = 'moving';
      let dropped = false;
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      c.mover.goTo(goal, { range: 1 });
      return {
        onTick: () => {
          if (!dropped && c.agent.entity.position.x > a.origin.x + 30) {
            dropped = true;
            for (const cmd of fillCommands(a, [[60, 1, 0, 60, 3, 10, 'stone_bricks']])) void c.cmd(cmd);
          }
        },
        done: () => state !== 'moving',
        evaluate: (s) => {
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - goal.x, end.z - goal.z);
          return { pass: state === 'arrived' && d <= 1.6, reason: state, extra: { endDist: +d.toFixed(2), wallDropped: dropped } };
        },
        cleanup: () => { for (const cmd of fillCommands(a, [[60, 1, 0, 60, 3, 10, 'air']])) void c.cmd(cmd); },
      };
    },
  },
  {
    name: 'unreachable', arena: 'flat', timeoutS: 30,
    async setup(c, a) {
      for (const cmd of fillCommands(a, [[50, 1, 6, 50, 4, 6, 'stone_bricks']])) await c.cmd(cmd);
      await place(c, c.agent.username, v(a, a.start), v(a, a.goal));
    },
    async run(c, a) {
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      c.mover.goTo(v(a, [50, 5, 6]), { range: 0.5 });
      return {
        done: () => state !== 'moving',
        evaluate: () => ({ pass: state.startsWith('failed'), reason: state }),
        cleanup: () => { for (const cmd of fillCommands(a, [[50, 1, 6, 50, 4, 6, 'air']])) void c.cmd(cmd); },
      };
    },
  },
  {
    // long cross-country route over the seeded terrain: planning latency matters here
    name: 'natural_long', arena: '', timeoutS: 90,
    async setup(c) {
      await c.cmd(`spreadplayers 76 8 0 1 false ${c.agent.username}`);
      await settle(c.agent);
    },
    async run(c) {
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      const goal = new Vec3(-24.5, c.agent.entity.position.y, 70.5);
      c.mover.goTo(goal, { range: 1.5, xz: true });
      return {
        done: () => state !== 'moving',
        evaluate: (s) => {
          const end = s.at(-1)!;
          const d = Math.hypot(end.x - goal.x, end.z - goal.z);
          const firstMove = s.findIndex((x, i) => i > 0 && Math.hypot(x.x - s[0]!.x, x.z - s[0]!.z) > 0.3);
          return { pass: state === 'arrived' && d <= 2.5, reason: state, extra: { endDist: +d.toFixed(2), firstMoveTicks: firstMove } };
        },
      };
    },
  },
  {
    name: 'natural', arena: '', timeoutS: 60,
    async setup(c) {
      await c.cmd(`spreadplayers 64 7 0 1 false ${c.tester.username}`);
      await sleep(1500);
      await c.cmd(`spreadplayers 76 8 0 1 false ${c.agent.username}`);
      await settle(c.agent);
    },
    async run(c) {
      let state = 'moving';
      c.mover.once('arrived', () => { state = 'arrived'; });
      c.mover.once('failed', (r: string) => { state = `failed:${r}`; });
      const ent = c.agent.players[c.tester.username]?.entity;
      if (!ent) throw new Error('agent cannot see tester');
      if (c.mover instanceof Locomotion) c.mover.approach(ent, { distance: 2.6 }); else c.mover.approach(ent, { distance: 2 });
      return {
        done: () => state !== 'moving',
        evaluate: (s) => {
          const end = s.at(-1)!;
          const t = c.tester.entity.position;
          const d = Math.hypot(end.x - t.x, end.z - t.z);
          return { pass: state === 'arrived' && d <= 3.6, reason: state, extra: { endDist: +d.toFixed(2) } };
        },
      };
    },
  },
];
SCENARIOS.push(...undergroundScenarios());

// ---- tester routes for follow scenarios ----------------------------------------------------

interface Leg { to: Vec3; mode: 'walk' | 'sprint' | 'sprintJump' | 'pause' | 'swim'; ticks?: number }
interface Route { legs: Leg[]; drive?: (tester: Bot) => void; onTick?: () => void }

function fieldRoute(a: Arena): Route {
  const P = (x: number, z: number) => v(a, [x, 1, z]);
  return { legs: [
    { to: P(40, 10), mode: 'walk' },
    { to: P(40, 50), mode: 'sprint' },
    { to: P(40, 50), mode: 'pause', ticks: 60 },
    { to: P(10, 40), mode: 'sprintJump' },
    { to: P(25, 25), mode: 'walk' },
    { to: P(25, 25), mode: 'pause', ticks: 40 },
    { to: P(12, 12), mode: 'walk' },
    { to: P(12, 12), mode: 'pause', ticks: 40 },
  ] };
}

function forestRoute(c: Ctx, a: Arena): Route {
  // the tester uses stock pathfinder through the trees (a stand-in for a human picking a way)
  const P = (x: number, z: number) => v(a, [x, 1, z]);
  return { legs: [
    { to: P(40, 6), mode: 'sprint' },
    { to: P(40, 6), mode: 'pause', ticks: 40 },
    { to: P(75, 24), mode: 'sprint' },
    { to: P(95, 15), mode: 'walk' },
    { to: P(95, 15), mode: 'pause', ticks: 40 },
  ], drive: (tester) => { void tester; void c; } };
}

function swimRoute(a: Arena): Route {
  const P = (x: number, y: number, z: number) => new Vec3(...world(a, x + 0.5, y, z + 0.5));
  return { legs: [
    { to: P(4, 1, 12), mode: 'sprint' },
    { to: P(10, -4, 12), mode: 'swim' },
    { to: P(29, -7, 5), mode: 'swim' },
    { to: P(29, -7, 18), mode: 'swim' },
    { to: P(11, -7, 18), mode: 'swim' },
    { to: P(23, -4, 12), mode: 'swim' }, // under the roofed strip
    { to: P(23, -4, 12), mode: 'pause', ticks: 60 },
    { to: P(31, -1, 12), mode: 'swim' },
    { to: P(37, 1, 12), mode: 'sprint' },
    { to: P(37, 1, 12), mode: 'pause', ticks: 60 },
  ] };
}

/** Follow a diving swimmer: the agent must swim under, keep up, and come up for air itself. */
async function swimFollowRun(c: Ctx, a: Arena) {
  const base = await followRun(c, a, swimRoute(a));
  const wet = (b: Bot, dy: number) => {
    const blk = b.blockAt(b.entity.position.offset(0, dy, 0));
    return !!blk && (['water', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column'].includes(blk.name) || !!(blk as unknown as { isWaterlogged?: boolean }).isWaterlogged);
  };
  let testerUnder = 0, bothUnder = 0, swimTicks = 0, minOxygen = 20, surfacings = 0, wasLow = false;
  // gap while free to follow: not breathing, and 3 s after a breath to catch back up
  const freeGaps: number[] = [];
  let sinceBreath = 1e9, breathTicks = 0, traceTick = 0, underAgent = 0, seenSprint = 0, seenSwimFlag = 0, seenSwimPose = 0;
  let poseSample = '';
  const testerTrace: number[][] = [];
  const onTick = () => {
    base.onTick();
    const mode = c.mover instanceof Locomotion ? c.mover.breath.status().mode : 'free';
    if (mode !== 'free') { sinceBreath = 0; breathTicks++; } else sinceBreath++;
    if (sinceBreath > 60) { const t = c.tester.entity.position, m = c.agent.entity.position; freeGaps.push(Math.hypot(t.x - m.x, t.y - m.y, t.z - m.z)); }
    // what other players see: pose metadata (index 6, SWIMMING) and shared flags (0x08 sprinting, 0x10 swimming)
    const seen = c.tester.entities[c.agent.entity.id] as unknown as { metadata?: unknown[] } | undefined;
    const md = seen?.metadata ?? [];
    const flags = Number(md[0] ?? 0), pose = md[6];
    if (wet(c.agent, 1.62)) { underAgent++; if (flags & 0x08) seenSprint++; if (flags & 0x10) seenSwimFlag++; if (pose === 3 || pose === 'swimming') seenSwimPose++; }
    if (traceTick === 200) poseSample = JSON.stringify(md.slice(0, 8));
    if (++traceTick % 10 === 0) { const t = c.tester.entity.position; testerTrace.push([traceTick, +t.x.toFixed(1), +t.y.toFixed(1), +t.z.toFixed(1)]); }
    const tu = wet(c.tester, 1.0), au = wet(c.agent, 1.0);
    if (tu) { testerUnder++; if (au) bothUnder++; }
    if (c.agent.controlState.sprint && (c.agent.entity as unknown as { isInWater?: boolean }).isInWater && wet(c.agent, 0.4)) swimTicks++;
    minOxygen = Math.min(minOxygen, c.agent.oxygenLevel ?? 20);
    const low = (c.agent.oxygenLevel ?? 20) < 20;
    if (wasLow && (c.agent.oxygenLevel ?? 20) >= 19 && !wet(c.agent, 1.62)) { surfacings++; wasLow = false; }
    if (low) wasLow = true;
  };
  return {
    ...base, onTick,
    evaluate: (samples: TickSample[]): Outcome => {
      const o = base.evaluate(samples);
      const underShare = testerUnder ? bothUnder / testerUnder : 0;
      const fg = [...freeGaps].sort((x, y) => x - y);
      const freeP95 = +(fg[Math.floor(0.95 * (fg.length - 1))] ?? 99).toFixed(2);
      const extra = { ...o.extra, testerTrace, seen: { underAgent, seenSprint, seenSwimFlag, seenSwimPose, poseSample }, freeGapP95: freeP95, breathS: +(breathTicks / 20).toFixed(1), underShare: +underShare.toFixed(2), swimTicks, minOxygen, surfacings, testerUnderS: +(testerUnder / 20).toFixed(1) };
      // dove with them most of the time, sprint-swam, kept up whenever not breathing, never ran
      // out of air (hp loss is checked by the harness); the overall gap is reported, not gated,
      // because the tester has water breathing and the agent must surface at least once
      const end = (o.extra as { endDist?: number } | undefined)?.endDist ?? 99;
      const pass = end < 5 && freeP95 < 7 && underShare >= 0.6 && swimTicks >= 100 && minOxygen >= 1;
      return { pass, reason: o.reason, extra };
    },
  };
}

async function followRun(c: Ctx, _a: Arena, route: Route) {
  const tester = c.tester;
  const ent = c.agent.players[tester.username]?.entity;
  if (!ent) throw new Error('agent cannot see tester');
  c.mover.follow(ent, { distance: 3 });
  let leg = 0, legTicks = 0, stuckLegs = 0;
  const usePathfinder = route.drive !== undefined;
  const dists: number[] = [];
  const testerSpeeds: number[] = [];
  let lastT = tester.entity.position.clone();
  const { goals } = pathfinderPkg;
  let pfGoalSet = -1;
  const onTick = () => {
    route.onTick?.();
    const p = tester.entity.position;
    testerSpeeds.push(Math.hypot(p.x - lastT.x, p.z - lastT.z) * 20);
    lastT = p.clone();
    dists.push(Math.hypot(p.x - c.agent.entity.position.x, p.z - c.agent.entity.position.z));
    const L = route.legs[leg];
    if (!L) { tester.clearControlStates(); return; }
    legTicks++;
    if (L.mode === 'pause') {
      tester.clearControlStates();
      if (usePathfinder) tester.pathfinder.setGoal(null);
      if (legTicks >= (L.ticks ?? 40)) { leg++; legTicks = 0; }
      return;
    }
    if (L.mode === 'swim') {
      // sprint-swim along a 3D waypoint (patched physics), like a player diving with W + sprint
      const dx = L.to.x - p.x, dy = L.to.y - p.y, dz = L.to.z - p.z;
      if (Math.hypot(dx, dy, dz) < 1.2 || legTicks > 600) { if (legTicks > 600) stuckLegs++; leg++; legTicks = 0; return; }
      void tester.look(yawTo(p.x, p.z, L.to.x, L.to.z), Math.atan2(dy, Math.hypot(dx, dz)), true);
      tester.setControlState('forward', true);
      tester.setControlState('sprint', true);
      tester.setControlState('jump', dy > 1.5);
      return;
    }
    const d = Math.hypot(L.to.x - p.x, L.to.z - p.z);
    if (d < 0.7 || legTicks > 600) { if (legTicks > 600) stuckLegs++; leg++; legTicks = 0; return; }
    if (usePathfinder) {
      if (pfGoalSet !== leg) {
        pfGoalSet = leg;
        tester.pathfinder.movements.allowSprinting = L.mode !== 'walk';
        tester.pathfinder.setGoal(new goals.GoalNear(L.to.x, L.to.y, L.to.z, 0.5));
      }
      return;
    }
    void tester.look(yawTo(p.x, p.z, L.to.x, L.to.z), 0, true);
    tester.setControlState('forward', true);
    tester.setControlState('sprint', L.mode !== 'walk');
    // in water a player holds jump to swim up and climb out over the edge
    tester.setControlState('jump', L.mode === 'sprintJump' || Boolean((tester.entity as unknown as { isInWater?: boolean }).isInWater));
  };
  return {
    onTick,
    done: () => leg >= route.legs.length,
    evaluate: (s: TickSample[]): Outcome => {
      const sorted = [...dists].sort((x, y) => x - y);
      const q = (p: number) => +(sorted[Math.floor(p * (sorted.length - 1))] ?? 0).toFixed(2);
      const tooClose = dists.filter((d) => d < 1.5).length;
      const far = dists.filter((d) => d > 8).length;
      // agent idle while the tester was moving and far enough that we should be moving too
      let lagStops = 0;
      for (let i = 1; i < Math.min(s.length, testerSpeeds.length); i++) {
        const sp = Math.hypot(s[i]!.x - s[i - 1]!.x, s[i]!.z - s[i - 1]!.z) * 20;
        if (sp < 0.5 && testerSpeeds[i]! > 2 && dists[i]! > 4.5) lagStops++;
      }
      const end = dists.at(-1) ?? 99;
      return {
        // a tester that never finished its route didn't test following (it stood still)
        pass: q(0.95) < 9 && end < 5 && stuckLegs === 0,
        reason: stuckLegs ? 'tester_stuck' : 'route_complete',
        extra: { testerStuckLegs: stuckLegs, distP50: q(0.5), distP95: q(0.95), distMax: q(1), tooCloseTicks: tooClose, farTicks: far, lagStopTicks: lagStops, endDist: +end.toFixed(2) },
      };
    },
    cleanup: () => { tester.clearControlStates(); if (usePathfinder) tester.pathfinder.setGoal(null); c.mover.stop(); },
  };
}

// ---- infrastructure -------------------------------------------------------------------------

async function place(c: Ctx, name: string, pos: Vec3, facing: Vec3) {
  const yawDeg = (-Math.atan2(facing.x - pos.x, facing.z - pos.z) * 180) / Math.PI; // notchian yaw
  await c.cmd(`tp ${name} ${pos.x.toFixed(2)} ${pos.y.toFixed(2)} ${pos.z.toFixed(2)} ${yawDeg.toFixed(1)} 0`);
  const bot = name === c.agent.username ? c.agent : c.tester;
  await settle(bot, pos);
}

async function settle(bot: Bot, near?: Vec3) {
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    const p = bot.entity?.position;
    const ok = p && bot.entity.onGround && bot.blockAt(p.offset(0, -0.5, 0)) && (!near || p.distanceTo(near) < 1.5)
      && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.01;
    if (ok) { await bot.waitForTicks(10); return; }
    await sleep(50);
  }
  throw new Error(`${bot.username} did not settle${near ? ` near ${near}` : ''} (at ${bot.entity?.position})`);
}

async function rebuild(c: Ctx, a: Arena) { await buildArena(c.cmd, a); }
async function ensureBuilt(c: Ctx, names: string[]) { await ensureArenas(c.cmd, names); }

function spawned(bot: Bot): Promise<void> {
  return new Promise((resolve, reject) => {
    bot.once('spawn', () => resolve());
    bot.once('kicked', (r) => reject(new Error(`kicked: ${String(r)}`)));
    bot.once('error', reject);
  });
}

function makeMover(impl: Impl, bot: Bot): Mover {
  return impl === 'ours' ? new Locomotion(bot) : new BaselineLocomotion(bot);
}

async function runOne(c: Ctx, sc: Scenario, rep: number, outDir: string) {
  const a = ARENAS[sc.arena] ?? (null as unknown as Arena);
  // park the tester out of the way unless the scenario uses it
  await c.cmd(`effect clear ${c.agent.username}`);
  if (sc.name !== 'hungry') await c.cmd(`effect give ${c.agent.username} minecraft:saturation 1 20 true`);
  await c.cmd(`effect give ${c.agent.username} minecraft:instant_health 1 5 true`);
  if (sc.setup) await sc.setup(c, a);
  const events: Array<{ t: number; ev: string; data?: unknown }> = [];
  const rec = startRecording(c.agent);
  const evNames = ['breath', 'swim', 'swim_steer', 'steer', 'plan', 'plan_start', 'stuck', 'failed', 'arrived', 'decision', 'block_changed', 'rubber_band', 'forced', 'guard', 'mode', 'avoid', 'plan_partial', 'error_tick'];
  if (c.mover instanceof Locomotion && process.env.LOCO_TRACE) c.mover.trace = [];
  const handlers = evNames.map((ev) => { const h = (data?: unknown) => { events.push({ t: rec.samples.length, ev, data }); rec.mark(ev, data as Record<string, unknown>); }; c.mover.on(ev, h); return [ev, h] as const; });
  const hp0 = c.agent.health;
  const t0 = Date.now();
  const r = await sc.run(c, a);
  if (r.onTick) c.agent.on('physicsTick', r.onTick);
  let timedOut = false;
  while (!r.done()) {
    if (Date.now() - t0 > sc.timeoutS * 1000) { timedOut = true; break; }
    await sleep(25);
  }
  const doneTick = rec.samples.length;
  await c.agent.waitForTicks(10);
  if (r.onTick) c.agent.removeListener('physicsTick', r.onTick);
  const recording = rec.stop();
  for (const [ev, h] of handlers) c.mover.removeListener(ev, h);
  c.mover.stop();
  r.cleanup?.();
  const samples = recording.samples;
  const outcome = timedOut ? { pass: false, reason: 'timeout', extra: r.evaluate(samples).extra } : r.evaluate(samples);
  const metrics: MovementMetrics = computeMetrics(samples.slice(0, doneTick + 10));
  const hpLoss = +(hp0 - Math.min(...samples.map((s) => s.hp))).toFixed(1);
  const lava = samples.some((s) => s.inLava);
  const loco = c.mover instanceof Locomotion ? {
    decisions: c.mover.stats.decisions, fallbacks: c.mover.stats.fallbacks, replans: { ...c.mover.stats.replans }, stuck: c.mover.stats.stuckRecoveries,
    planMsMax: +Math.max(0, ...c.mover.stats.planMs).toFixed(1), planMsP95: +pct(c.mover.stats.planMs, 0.95).toFixed(1),
    planMs: c.mover.stats.planMs.map((x) => +x.toFixed(1)), decisionMsP95: +pct(c.mover.stats.decisionMs, 0.95).toFixed(2),
  } : undefined;
  if (c.mover instanceof Locomotion) { c.mover.stats.decisions = 0; c.mover.stats.fallbacks = 0; c.mover.stats.replans = {}; c.mover.stats.stuckRecoveries = 0; c.mover.stats.planMs = []; c.mover.stats.decisionMs = []; }
  const plans = events.filter((e) => e.ev === 'plan').length;
  const result = {
    scenario: sc.name, impl: c.impl, rep,
    pass: outcome.pass && hpLoss === 0 && !lava, reason: outcome.reason, ...outcome.extra,
    hpLoss, lava, timeS: +((doneTick) / 20).toFixed(2), plans,
    cpuPct: +(((recording.cpuUserMs + recording.cpuSystemMs) / recording.wallMs) * 100).toFixed(1),
    eventLoopP99Ms: +recording.eventLoop.p99.toFixed(1), tickIntervalP95Ms: +recording.tickIntervalMs.p95.toFixed(1),
    loco, metrics,
  };
  writeFileSync(`${outDir}/${c.impl}-${sc.name}-${rep}.json`, JSON.stringify({ result, events, samples, recording: { ...recording, samples: undefined } }));
  return result;
}

function pct(v: number[], p: number) { if (!v.length) return 0; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; }

const LOCK = '.local/movement-harness.lock';
function takeLock() {
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
    if (alive) throw new Error(`another movement harness (pid ${pid}) is using the server; wait for it or kill it`);
  }
  writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ } });
}

async function main() {
  takeLock();
  const start = spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' });
  if (start.status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (c: string) => rcon.send(c);
  await assertServerFree(cmd, [AGENT_NAME, TESTER_NAME], Boolean(args['allow-players']));
  for (const c of ['gamerule advance_time false', 'time set 6000', 'gamerule advance_weather false', 'weather clear', 'gamerule spawn_mobs false']) await cmd(c);

  const impls = String(args.impl).split(',').filter(Boolean) as Impl[];
  const wanted = String(args.scenario).split(',').filter(Boolean);
  const scenarios = wanted.length ? SCENARIOS.filter((s) => wanted.includes(s.name)) : SCENARIOS;
  if (!scenarios.length) throw new Error(`no scenarios match ${wanted}`);
  const reps = Number(args.reps);
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + (args.label ? `-${args.label}` : '');
  const outDir = `artifacts/movement/${runId}`;
  mkdirSync(outDir, { recursive: true });
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain']).stdout.toString().trim().length > 0;

  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER_NAME, version: VERSION, auth: 'offline' });
  await spawned(tester);
  fixSprintPacket(tester as never); // a correct player: the server sees its sprinting
  tester.loadPlugin(pathfinderPkg.pathfinder);
  const tm = new pathfinderPkg.Movements(tester);
  tm.canDig = false;
  tester.pathfinder.setMovements(tm);

  const results: unknown[] = [];
  for (const impl of impls) {
    const agent = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: AGENT_NAME, version: VERSION, auth: 'offline' });
    await spawned(agent);
    const ctx: Ctx = { rcon, agent, tester, mover: makeMover(impl, agent), impl, cmd };
    await ensureBuilt(ctx, [...new Set(scenarios.map((s) => s.arena))]);
    for (const sc of scenarios) {
      for (let rep = 0; rep < reps; rep++) {
        // someone joined mid-run (a playtest): stop cleanly instead of rebuilding arenas around them
        await assertServerFree(cmd, [AGENT_NAME, TESTER_NAME], Boolean(args['allow-players']));
        // keep the tester near the arena so it's a live observer, but off the route
        try {
          if (sc.arena && !['approach', 'follow_field', 'follow_forest', 'follow_dive'].includes(sc.name)) {
            const a = ARENAS[sc.arena]!;
            await place(ctx, tester.username, v(a, [a.size.x - 2, 1, 0]), v(a, a.start));
          }
          const r = await runOne(ctx, sc, rep, outDir);
          results.push(r);
          printRow(r as Row);
        } catch (err) {
          const r = { scenario: sc.name, impl, rep, pass: false, reason: `error: ${(err as Error).message}` };
          results.push(r);
          console.log(`ERROR ${impl} ${sc.name}#${rep}: ${(err as Error).message}`);
          ctx.mover.stop();
        }
      }
    }
    ctx.mover.destroy();
    agent.quit();
    await sleep(1500);
  }
  tester.quit();
  await rcon.end();
  const summary = { run: runId, commit, dirty, mcVersion: VERSION, node: process.version, platform: `${process.platform}-${process.arch}`, results };
  writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (args['save-summary']) { mkdirSync('bench/movement', { recursive: true }); writeFileSync(`bench/movement/${runId}.json`, JSON.stringify(summary, null, 2)); }
  console.log(`\n${results.filter((r) => (r as Row).pass).length}/${results.length} passed -> ${outDir}`);
  process.exit(0);
}

type Row = { scenario: string; impl: string; rep: number; pass: boolean; reason: string; timeS?: number; endDist?: number; metrics?: MovementMetrics; [k: string]: unknown };
function printRow(r: Row) {
  const m = r.metrics;
  const f = (n: number | undefined, w = 6) => String(n ?? '-').padStart(w);
  const extra = ['distP50', 'distP95', 'tooCloseTicks', 'lagStopTicks', 'faceErrDeg', 'hpLoss'].filter((k) => r[k] !== undefined && r[k] !== 0).map((k) => `${k}=${r[k]}`).join(' ');
  console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.impl.padEnd(8)} ${r.scenario.padEnd(13)} t=${f(r.timeS)}s v=${f(m?.progressSpeed)} avg=${f(m?.avgSpeed)} eff=${f(m?.pathEfficiency, 4)} stops=${f(m?.stops, 2)} col=${f(m?.collisionTicks, 3)} jumps=${f(m?.jumps, 3)} sj%=${f(m?.fracSprintJumpSpeed, 4)} camP95=${f(m?.camYawRateP95, 5)} mis=${f(m?.camMisalignP50, 5)} tick95=${f(m?.tickMsP95, 5)} ${r.reason} ${extra}`);
}

main().catch((err) => { console.error('HARNESS ERROR', err); process.exit(1); });
