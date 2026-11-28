/**
 * Breath management: how much air the player has, where it can breathe, and when it must go.
 *
 * Layering (see docs/ARCHITECTURE.md "Breath"):
 * - This module is perception + a reflex rule. It runs every tick inside locomotion, whatever
 *   the current task, and never waits for a language model.
 * - Higher layers (task planner / model, later) read `status()` to reason about underwater work
 *   ("8 s of air, an air pocket 6 blocks west") and may tune a bounded `BreathPolicy` for a
 *   mission (keep a bigger reserve, refill only partly, avoid the surface). They cannot disable
 *   the reflex or push the reserve below a safety floor.
 * - Air sources are found by a flood fill through the water we can actually swim, so the cost is
 *   swim distance (round walls and roofs), not straight-line distance. Sources: open surface,
 *   enclosed air pockets (caves, under roofs, shipwrecks), the inside of a door (the classic
 *   placed-door pocket), and bubble columns (vanilla does not drain air while the eyes are in a
 *   bubble column; not yet verified in-world here).
 * Not implemented yet (needs item/placement skills): making a pocket by placing a door, drinking
 * water breathing, equipping a turtle helmet. The policy and source kinds leave room for them.
 */
import { Vec3 } from 'vec3';
import { isWaterAt } from './physics-fix.ts';
import { blockKey, type World } from './sim.ts';

export type AirKind = 'surface' | 'pocket' | 'door' | 'bubble_column';
export interface AirSource {
  kind: AirKind;
  /** where to put the body (block centre, feet y) so the eyes are in breathable space */
  stand: Vec3;
  /** swim distance in blocks along the flood fill (axis steps: an overestimate on diagonals) */
  distance: number;
  /** estimated ticks to get there at a conservative swim speed */
  ticks: number;
  /** waypoints (block centres, feet y) from us to `stand` */
  route: Vec3[];
}

export interface BreathPolicy {
  /** ticks of air to keep in hand on arrival at the source (floor: MIN_RESERVE) */
  reserveTicks: number;
  /** oxygen level (0-20) to refill to before going back under (>= 8) */
  refillTo: number;
  /** source kinds the reflex may use; it always falls back to any source when out of options */
  allowed: AirKind[];
  /** flood-fill radius in blocks (bounded for cost) */
  searchRadius: number;
  /** take a breath on the way when a source is at most this many ticks away (0 = only when needed) */
  topUpTicks: number;
}
export const MIN_RESERVE = 30; // 1.5 s: never cut it finer than this, whatever a mission asks
/** refilling at the top with no need to stay under: let go once air is back to this (of 20) */
export const RELEASE_AT_TOP = 10;
export const DEFAULT_POLICY: BreathPolicy = { reserveTicks: 50, refillTo: 19, allowed: ['surface', 'pocket', 'door', 'bubble_column'], searchRadius: 28, topUpTicks: 20 };

export interface BreathStatus {
  oxygen: number; // 0-20 as the server reports it (15 ticks of air each)
  ticksLeft: number; // Infinity under water breathing / conduit power
  underwater: boolean; // eyes in water (and not in a bubble column)
  protectedBy: string[];
  sources: AirSource[]; // cheapest first (last search)
  mode: 'free' | 'going_for_air' | 'refilling';
  target: AirSource | null;
}

/**
 * Conservative swim speeds for planning (blocks/tick). Physics (physics-fix.ts): sprint-swim
 * ~0.196 level, ~0.3 rising with jump held; we budget slower for turns and corners.
 */
const PLAN_SPEED = 0.15; // horizontal / fallback
const PLAN_RISE = 0.22;
const PLAN_SINK = 0.18;
function routeTicks(route: Vec3[]): number {
  let t = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!, b = route[i]!;
    const dy = b.y - a.y;
    t += dy > 0 ? dy / PLAN_RISE : dy < 0 ? -dy / PLAN_SINK : Math.hypot(b.x - a.x, b.z - a.z) / PLAN_SPEED;
  }
  return Math.ceil(t);
}
const STAND_EYE = 1.62;
const MAX_NODES = 4000; // ~13 blocks in every direction; the straight-up probe covers deep open water

export interface BreathInputs {
  pos: Vec3; // feet
  oxygen: number;
  effects: string[]; // effect names currently active (registry names, e.g. 'WaterBreathing')
  respiration: number; // helmet enchant level
  world: World;
  /** the current task keeps us under water (e.g. following someone who is submerged). Without it
   *  we only go for air when we must, and stop refilling once breathing at the top. Default true. */
  stayingUnder?: boolean;
}

export function airTicksLeft(i: BreathInputs): { ticks: number; protectedBy: string[] } {
  const prot = i.effects.filter((e) => e === 'WaterBreathing' || e === 'ConduitPower');
  if (prot.length) return { ticks: Infinity, protectedBy: prot };
  // Respiration r: each tick the air loss is skipped with probability r/(r+1)
  return { ticks: i.oxygen * 15 * (i.respiration + 1), protectedBy: [] };
}

const isDoor = (name: string) => name.endsWith('_door');
const WATERY = new Set(['water', 'flowing_water', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']);
// per-cell flags, cached for one search (each cell is read as a neighbour, an eye block, a roof)
const F_LOADED = 1, F_WATER = 2, F_SOLID = 4, F_DOOR = 8, F_BUBBLE = 16;

class Cells {
  private cache = new Map<number, number>();
  private v = new Vec3(0, 0, 0);
  constructor(private world: World) {}
  at(x: number, y: number, z: number): number {
    const k = blockKey(x, y, z);
    let f = this.cache.get(k);
    if (f === undefined) {
      this.v.x = x; this.v.y = y; this.v.z = z;
      const b = this.world.getBlock(this.v) as (ReturnType<World['getBlock']> & { isWaterlogged?: boolean }) | null;
      f = 0;
      if (b) {
        f |= F_LOADED;
        if (WATERY.has(b.name) || b.isWaterlogged) f |= F_WATER;
        if (b.boundingBox === 'block') f |= F_SOLID;
        if (isDoor(b.name)) f |= F_DOOR;
        if (b.name === 'bubble_column') f |= F_BUBBLE;
      }
      this.cache.set(k, f);
    }
    return f;
  }
}

/** Is the block at feet+1.62 breathable for a body whose feet are in this block? */
function breathableAt(c: Cells, x: number, y: number, z: number): AirKind | null {
  const ey = y + 1; // eye at feet + 1.62 sits in the block above the feet block
  const f = c.at(x, ey, z);
  if (!(f & F_LOADED)) return null;
  if (f & F_BUBBLE) return 'bubble_column';
  if (f & F_WATER) return null;
  if (f & F_DOOR) return 'door';
  if (f & F_SOLID) return null;
  // open to the sky (or at least two clear blocks up) reads as the surface; otherwise a pocket
  for (let dy = 1; dy <= 2; dy++) {
    const g = c.at(x, ey + dy, z);
    if (!(g & F_LOADED) || g & F_SOLID) return 'pocket';
  }
  return 'surface';
}

function swimmable(c: Cells, x: number, y: number, z: number): boolean {
  const f = c.at(x, y, z);
  return (f & F_LOADED) !== 0 && (f & F_SOLID) === 0 && (f & (F_WATER | F_BUBBLE)) !== 0;
}

/**
 * Flood fill from our block through swimmable water (6-connected, bounded) and collect every
 * place where a body can hold its head in breathable space. Returns sources cheapest first.
 */
export function findAirSources(world: World, from: Vec3, radius = DEFAULT_POLICY.searchRadius): AirSource[] {
  const cells = new Cells(world);
  const sx = Math.floor(from.x), sy = Math.floor(from.y + 0.3), sz = Math.floor(from.z);
  const key = blockKey;
  const parent = new Map<number, number | null>();
  const cell = new Map<number, [number, number, number]>();
  const dist = new Map<number, number>();
  const queue: Array<[number, number, number]> = [[sx, sy, sz]];
  parent.set(key(sx, sy, sz), null); dist.set(key(sx, sy, sz), 0); cell.set(key(sx, sy, sz), [sx, sy, sz]);
  const out: AirSource[] = [];
  const seenKinds = new Map<AirKind, number>();
  for (let qi = 0; qi < queue.length && qi < MAX_NODES; qi++) {
    const [x, y, z] = queue[qi]!;
    const k = key(x, y, z);
    const d = dist.get(k)!;
    const kind = breathableAt(cells, x, y, z);
    if (kind) {
      // keep the few nearest of each kind; a planner can ask again from elsewhere
      const n = seenKinds.get(kind) ?? 0;
      if (n < 3) {
        seenKinds.set(kind, n + 1);
        const route = routeTo(parent, cell, k);
        out.push({ kind, stand: new Vec3(x + 0.5, y, z + 0.5), distance: d, ticks: routeTicks(route), route });
      }
      continue; // don't search beyond a breathable spot through it
    }
    for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]] as const) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      if (Math.abs(nx - sx) > radius || Math.abs(ny - sy) > radius || Math.abs(nz - sz) > radius) continue;
      const nk = key(nx, ny, nz);
      if (parent.has(nk)) continue;
      if (!swimmable(cells, nx, ny, nz)) continue;
      parent.set(nk, k); dist.set(nk, d + 1); cell.set(nk, [nx, ny, nz]);
      queue.push([nx, ny, nz]);
    }
  }
  // Open deep water: the bounded fill (~16 blocks in every direction) may not reach the top,
  // so also look straight up the water column we're in.
  if (!out.some((o) => o.route.every((p) => Math.floor(p.x) === sx && Math.floor(p.z) === sz))) {
    const route: Vec3[] = [];
    for (let y = sy; y <= sy + 64; y++) {
      if (!swimmable(cells, sx, y, sz)) break;
      route.push(new Vec3(sx + 0.5, y, sz + 0.5));
      const kind = breathableAt(cells, sx, y, sz);
      if (kind) { out.push({ kind, stand: route[route.length - 1]!.clone(), distance: y - sy, ticks: routeTicks(route), route }); break; }
    }
  }
  return out.sort((a, b) => a.ticks - b.ticks);
}

function routeTo(parent: Map<number, number | null>, cell: Map<number, [number, number, number]>, k: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let c: number | null | undefined = k; c !== null && c !== undefined; c = parent.get(c)) {
    const [x, y, z] = cell.get(c)!;
    pts.push(new Vec3(x + 0.5, y, z + 0.5));
  }
  return pts.reverse();
}

const spotKey = (v: Vec3) => `${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`;

/** Clamp a mission's policy request to safe bounds. */
export function sanitizePolicy(p: Partial<BreathPolicy>, base: BreathPolicy = DEFAULT_POLICY): BreathPolicy {
  const allowed = (p.allowed ?? base.allowed).filter((k): k is AirKind => ['surface', 'pocket', 'door', 'bubble_column'].includes(k));
  return {
    reserveTicks: Math.max(MIN_RESERVE, Math.min(200, Math.round(p.reserveTicks ?? base.reserveTicks))),
    refillTo: Math.max(8, Math.min(20, Math.round(p.refillTo ?? base.refillTo))),
    allowed: allowed.length ? allowed : base.allowed,
    searchRadius: Math.max(8, Math.min(40, Math.round(p.searchRadius ?? base.searchRadius))),
    topUpTicks: Math.max(0, Math.min(60, Math.round(p.topUpTicks ?? base.topUpTicks))),
  };
}

/**
 * The reflex rule. Call every tick; it searches for air only when it matters (submerged and
 * below full air), at most every few ticks. `decide` tells the controller whether breath takes
 * over this tick and where to go.
 */
export class Breath {
  policy: BreathPolicy = { ...DEFAULT_POLICY };
  private last: BreathStatus = { oxygen: 20, ticksLeft: 300, underwater: false, protectedBy: [], sources: [], mode: 'free', target: null };
  private lastSearchTick = -1e9;
  private lastAir: Vec3 | null = null;
  /** spots we got to but could not breathe at (too tight, blocked): key -> expiry tick */
  private bad = new Map<string, number>();
  private nearSince = -1;
  private underSince = -1; // refilling: eyes back under since (bobbing at the surface is normal)

  setPolicy(p: Partial<BreathPolicy>): BreathPolicy { this.policy = sanitizePolicy(p, this.policy); return this.policy; }
  resetPolicy(): void { this.policy = { ...DEFAULT_POLICY }; }
  status(): BreathStatus { return this.last; }

  /** Ticks of air needed to reach `s` with the reserve in hand (25% slack on the estimate). */
  needed(s: AirSource): number { return Math.ceil(s.ticks * 1.25) + this.policy.reserveTicks; }

  decide(i: BreathInputs, tick: number): BreathStatus {
    const { ticks, protectedBy } = airTicksLeft(i);
    const eyeBlock = i.world.getBlock(i.pos.offset(0, STAND_EYE, 0).floored());
    const inBubbles = eyeBlock?.name === 'bubble_column';
    const underwater = !inBubbles && isWaterAt(i.world as never, i.pos as never, STAND_EYE);
    const prev = this.last;
    if (!underwater) this.lastAir = i.pos.clone();
    let mode = prev.mode;
    let target = prev.target;
    let sources = prev.sources;
    // plenty of air: look rarely; getting close to needing it: look often
    const searchEvery = mode !== 'free' ? 20 : ticks > 200 ? 30 : 10;
    if (underwater && ticks !== Infinity && i.oxygen < 20 && tick - this.lastSearchTick >= searchEvery) {
      sources = findAirSources(i.world, i.pos, this.policy.searchRadius);
      this.lastSearchTick = tick;
      if (!sources.length && this.lastAir) {
        // nothing in range: head back to where we last breathed (straight-line estimate)
        const d = this.lastAir.distanceTo(i.pos);
        sources = [{ kind: 'surface', stand: this.lastAir.clone(), distance: d, ticks: Math.ceil(d / PLAN_SPEED), route: [this.lastAir.clone()] }];
      }
    }
    const ok = (s: AirSource) => (this.bad.get(spotKey(s.stand)) ?? -1) < tick;
    const usable = sources.filter((s) => ok(s) && this.policy.allowed.includes(s.kind));
    const pick = (usable.length ? usable : sources.filter(ok))[0] ?? null;
    if (mode === 'free') {
      if (underwater && pick && ticks <= this.needed(pick)) { mode = 'going_for_air'; target = pick; }
      // top up while it's cheap: air within ~1 s and a third of the bar gone (players breathe
      // when passing the surface instead of waiting until the last moment)
      else if (underwater && pick && (i.stayingUnder ?? true) && pick.ticks <= this.policy.topUpTicks && i.oxygen <= 13) { mode = 'going_for_air'; target = pick; }
      else if (underwater && !pick && ticks <= this.policy.reserveTicks * 2) { mode = 'going_for_air'; target = null; } // blind: straight up
    } else if (mode === 'going_for_air') {
      // got there but still can't breathe for ~2 s (too tight, a ledge in the way): try elsewhere
      if (underwater && target && Math.hypot(target.stand.x - i.pos.x, target.stand.z - i.pos.z) < 1.2 && Math.abs(target.stand.y - i.pos.y) < 1.5) {
        if (this.nearSince < 0) this.nearSince = tick;
        else if (tick - this.nearSince > 40) { this.bad.set(spotKey(target.stand), tick + 600); target = null; this.nearSince = -1; this.lastSearchTick = -1e9; }
      } else this.nearSince = -1;
      if (!underwater) mode = 'refilling';
      else if (pick && target && pick.ticks < target.ticks - 15) target = pick; // something closer turned up
      else if (pick && !target) target = pick;
    }
    if (mode === 'refilling') {
      if (underwater) { if (this.underSince < 0) this.underSince = tick; } else this.underSince = -1;
      if (underwater && tick - this.underSince > 15) { mode = 'going_for_air'; this.underSince = -1; } // really slipped back under
      // done; or, staying at the top, half a bar back (about 2 s): let go with less and a route that
      // dips back under drowns it (A8 mission 7 seed 4 was let go at 3 of 20 and went back down)
      else if (i.oxygen >= this.policy.refillTo || (!(i.stayingUnder ?? true) && !underwater && i.oxygen >= RELEASE_AT_TOP)) { mode = 'free'; target = null; }
    }
    if (ticks === Infinity) { mode = 'free'; target = null; }
    this.last = { oxygen: i.oxygen, ticksLeft: ticks, underwater, protectedBy, sources, mode, target };
    return this.last;
  }
}
