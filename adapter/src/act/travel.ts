/**
 * Travel that digs and places (ROADMAP A6 "Travel digs and places blocks when that is what a
 * player would do"): when walking can't get there, plan a route that may break and place blocks
 * (planner.ts `planWork`: mineflayer-pathfinder's dig, tower and bridge moves) and walk it one
 * step at a time, doing each step's work with the same hands a program uses (`mine`, `place`,
 * `pillar`): out of a pit, through a thin wall, up a short ledge, across a gap.
 *
 * Never through someone's build (`builtReason`): if that is the only way it fails and says so.
 * A block the server keeps (spawn protection, a claim, adventure mode: `mine` checks the server's
 * own update) or a placed block that doesn't stay ends the attempt with `refused`. Locomotion stays the only writer of keys and camera.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { goals, planWork, SCAFFOLD, type WorkNode } from '../locomotion/planner.ts';
import { lineOfSight, type WorkLog } from '../tasks/gather.ts';
import { builtReason } from './built.ts';
import { aimAt, eyeOf, walkTo } from './body.ts';
import type { ProgramMover } from './hands.ts';
import { ProgramFailure } from './interpreter.ts';
import type { Prim } from './program.ts';

/** plans per trip (each replans from where it stands after a walk didn't reach the next step) */
const MAX_PLANS = 6;
/** blocks broken and placed one route may ask for: more is a tunnelling project, not a way past */
const MAX_WORK = 32;

export type TravelLog = Extract<WorkLog, { kind: 'travel_plan' }>;

export interface TravelDeps {
  bot: Bot;
  loco: ProgramMover;
  /** a program primitive (`mine`, `place`, `pillar`), run by the agent's hands */
  prim: (p: Prim, stopped: () => boolean) => Promise<void>;
  log?: (l: TravelLog) => void;
}

const fail = (reason: string): never => { throw new ProgramFailure(reason); };
const SOLID = (b: { boundingBox: string } | null) => b?.boundingBox === 'block';
const at = (n: { x: number; y: number; z: number }) => new Vec3(n.x, n.y, n.z);

/**
 * Get within `range` of `target()` (re-read at each plan: a player may move), digging and placing
 * where the route needs it. Throws a ProgramFailure with the reason when it can't.
 */
export async function travelByWork(d: TravelDeps, target: () => Vec3, range: number, stopped: () => boolean): Promise<void> {
  const { bot } = d;
  const near = () => bot.entity.position.distanceTo(target()) <= range + 0.5;
  for (let plan = 0; plan < MAX_PLANS && !stopped(); plan++) {
    if (near()) return;
    const t = target();
    const r = await planWork(bot, bot.entity.position, new goals.GoalNear(t.x, t.y, t.z, Math.max(1, range)), (p) => builtReason(bot, p));
    const dig = r.path.reduce((n, s) => n + s.toBreak.length, 0), place = r.path.reduce((n, s) => n + s.toPlace.length, 0);
    const route = r.path.filter((n) => n.toBreak.length || n.toPlace.length).map((n) => `${n.x} ${n.y} ${n.z}${n.toBreak.length ? ` dig ${n.toBreak.map((c) => c.join(',')).join(' ')}` : ''}${n.toPlace.map((q) => ` place ${q.ref.join(',')}+${q.face.join(',')}${q.jump ? ' jump' : ''}`).join('')}`);
    d.log?.({ kind: 'travel_plan', status: r.status, nodes: r.path.length, dig, place, ms: Math.round(r.ms), route, ...(r.ruledOut ? { ruledOut: r.ruledOut } : {}) });
    if (stopped()) return;
    if (r.status !== 'success') {
      if (r.ruledOut) fail(`blocked_by_build: the only way is through someone's build: ${r.ruledOut}; go round some other way or decide to break it`);
      fail(`no_way: not even digging or placing gets there${place === 0 && !hasScaffold(bot) ? ' (no blocks to pillar or bridge with)' : ''}`);
    }
    if (dig + place > MAX_WORK) fail(`too_much_work: the way there means breaking or placing ${dig + place} blocks`);
    if (await walkRoute(d, r.path, stopped)) continue; // a walk fell short: plan again from here
    if (near() || stopped()) return;
    // the route ends on a block cell; the target may be a little off it (a player standing there)
    await walkTo(bot, d.loco, target(), { range, maxTicks: 200, cancelled: stopped });
  }
  if (!stopped() && !near()) fail('cant_get_there: still not there after digging and placing');
}

/** Walk the route, doing each step's work. Returns true when a walk fell short (replan). */
async function walkRoute(d: TravelDeps, path: WorkNode[], stopped: () => boolean): Promise<boolean> {
  const { bot, loco } = d;
  let i = 0;
  while (i < path.length && !stopped()) {
    // walk to the step before the next one with work (the walk planner finds the way there)
    let w = i;
    while (w < path.length && !path[w]!.toBreak.length && !path[w]!.toPlace.length) w++;
    const stand = w === 0 ? null : path[w - 1]!;
    if (stand && !(await stepTo(d, stand, stopped))) return true;
    if (w >= path.length) return false;
    const n = path[w]!;
    await breakAll(d, n.toBreak, stopped);
    for (const pl of n.toPlace) await placeOne(d, pl, stopped);
    if (stopped()) return false;
    // a pillar step leaves us standing on it already
    if (!(await stepTo(d, n, stopped))) return true;
    i = w + 1;
  }
  if (!stopped()) loco.lookAt?.(null);
  return false;
}

const onNode = (bot: Bot, n: { x: number; y: number; z: number }) => {
  const p = bot.entity.position;
  return Math.floor(p.x) === n.x && Math.floor(p.z) === n.z && Math.abs(p.y - n.y) < 0.6;
};

async function stepTo(d: TravelDeps, n: WorkNode, stopped: () => boolean): Promise<boolean> {
  if (onNode(d.bot, n) && d.bot.entity.onGround) return true;
  await walkTo(d.bot, d.loco, new Vec3(n.x + 0.5, n.y, n.z + 0.5), { range: 0.45, maxTicks: 400, cancelled: stopped });
  return onNode(d.bot, n);
}

/** Break the step's blocks, the ones in sight first (the block above our head opens the way to the one beyond it). */
async function breakAll(d: TravelDeps, cells: Array<[number, number, number]>, stopped: () => boolean): Promise<void> {
  const { bot } = d;
  const left = cells.filter((c) => SOLID(bot.blockAt(new Vec3(...c))) || !/^(air|cave_air|void_air)$/.test(bot.blockAt(new Vec3(...c))?.name ?? 'air'));
  while (left.length && !stopped()) {
    const k = left.findIndex((c) => lineOfSight(bot, eyeOf(bot), new Vec3(...c)));
    const c = left.splice(k < 0 ? 0 : k, 1)[0]!;
    // a block the server keeps (spawn protection, a claim) fails `refused` in `mine` itself
    await d.prim({ op: 'mine', pos: c }, stopped);
  }
}

/** Place one of the step's blocks with a scaffold block we carry. */
async function placeOne(d: TravelDeps, pl: WorkNode['toPlace'][number], stopped: () => boolean): Promise<void> {
  const { bot, loco } = d;
  const cell = new Vec3(...pl.ref).offset(...pl.face);
  if (SOLID(bot.blockAt(cell))) return; // already there (an earlier try)
  const item = scaffoldItem(bot) ?? fail('no_blocks: nothing to pillar or bridge with');
  try { await placeStep(d, pl, cell, item, stopped); } catch (e) {
    // mineflayer's "No block has been placed": the server never showed it (a protected spot)
    if (!(e instanceof ProgramFailure) && /placed|still air/i.test((e as Error).message)) fail(`refused: the block placed at ${cell.x} ${cell.y} ${cell.z} didn't stay (protected here?)`);
    throw e;
  }
  if (stopped()) return;
  await bot.waitForTicks(2);
  if (!SOLID(bot.blockAt(cell))) fail(`refused: the block placed at ${cell.x} ${cell.y} ${cell.z} didn't stay (protected here?)`);
}

async function placeStep(d: TravelDeps, pl: WorkNode['toPlace'][number], cell: Vec3, item: string, stopped: () => boolean): Promise<void> {
  const { loco } = d;
  if (pl.jump) {
    await d.prim({ op: 'pillar', item, height: 1 }, stopped);
  } else if (pl.face[1] === 0) {
    // bridging: the floor of the next step, against the side of the block we stand on. Sneak
    // backwards to its edge, looking down at that side, then place on it (as a player bridges)
    await sneakToEdge(d, new Vec3(...pl.ref), new Vec3(...pl.face), stopped);
    if (stopped()) return;
    try {
      await d.prim({ op: 'place', item, pos: [cell.x, cell.y, cell.z] }, stopped);
    } finally {
      if (!stopped()) loco.drive?.(null);
    }
  } else {
    await d.prim({ op: 'place', item, pos: [cell.x, cell.y, cell.z] }, stopped);
  }
}

/** hold back + sneak, facing away from `dir`, until our middle is just past the edge of `ref`'s `dir` side */
async function sneakToEdge(d: TravelDeps, ref: Vec3, dir: Vec3, stopped: () => boolean): Promise<void> {
  const { bot, loco } = d;
  if (!loco.drive) fail('unsupported');
  const edge = ref.offset(0.5 + dir.x * 0.5, 1, 0.5 + dir.z * 0.5);
  const past = () => (bot.entity.position.x - edge.x) * dir.x + (bot.entity.position.z - edge.z) * dir.z;
  // the side face we will place on, seen from just past the edge: about 80 degrees down
  const face = ref.offset(0.5 + dir.x * 0.5, 0.5, 0.5 + dir.z * 0.5);
  // face away from the gap, looking steeply down just behind us; turn first (backing up while still
  // facing the gap would walk away from it)
  const behind = () => eyeOf(bot).offset(-dir.x * 0.35, -2, -dir.z * 0.35);
  await aimAt(bot, loco, behind, stopped, 30, { yaw: 0.15, pitch: 0.3 });
  let best = past(), still = 0;
  for (let t = 0; t < 60 && !stopped(); t++) {
    if (past() > 0.05) break;
    loco.lookAt?.(behind());
    loco.drive!({ back: true, sneak: true });
    await bot.waitForTicks(1);
    if (past() > best + 0.005) { best = past(); still = 0; } else if (++still > 15) break;
  }
  if (stopped()) return;
  loco.drive!({ sneak: true }); // stay crouched at the edge while placing
  loco.lookAt?.(face);
  await bot.waitForTicks(6);
}

function hasScaffold(bot: Bot): boolean { return scaffoldItem(bot) !== null; }
function scaffoldItem(bot: Bot): string | null {
  const items = bot.inventory.items();
  for (const n of SCAFFOLD) if (items.some((i) => i.name === n)) return n;
  return null;
}
