/**
 * Path planning: mineflayer-pathfinder's A* and terrain move generator (MIT), used as a library.
 * We do not load its plugin, so its executor never touches the controls; our controller is the
 * only writer. Search is time-sliced across physics ticks so planning never stalls the loop.
 */
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { blockKey } from './sim.ts';

const require = createRequire(import.meta.url);
const AStar = require('mineflayer-pathfinder/lib/astar.js');
const Move = require('mineflayer-pathfinder/lib/move.js');
const { Movements, goals } = pathfinderPkg;

export interface PathNode {
  x: number; y: number; z: number; // block coordinates of the feet block
  cx: number; cz: number; // block centre
  parkour: boolean;
}

export type PlanStatus = 'success' | 'timeout' | 'noPath';
export interface PlanResult {
  status: PlanStatus;
  path: PathNode[];
  ms: number; // wall time from start to result
  computeMs: number; // CPU-ish time spent inside compute() slices
  visited: number;
  goalKey: string;
  lookups?: { hits: number; misses: number };
}

export interface PlanRequest {
  goal: InstanceType<typeof goals.GoalNear> | InstanceType<typeof goals.GoalBlock> | InstanceType<typeof goals.GoalXZ>;
  goalKey: string;
  timeoutMs?: number;
}

/**
 * Movements with a per-search block cache. A* asks for the same neighbouring blocks many times
 * and each `bot.blockAt` builds a fresh Block (plus a block-entity lookup); profiling showed that
 * dominated planning time. The derived fields depend only on absolute position, so caching by
 * position is exact for the lifetime of one search.
 */
class CachedMovements extends Movements {
  private cache = new Map<number, unknown>();
  hits = 0; misses = 0;
  clearBlockCache() { this.cache.clear(); this.hits = 0; this.misses = 0; }
  /**
   * A dive (a drop deeper than maxDropDown, into water) costs extra: getting out of the water at
   * the bottom is slow and the planner can't see how hard (a cave pool with a cramped spiral out
   * stalled the `natural` hillside route). Dive only when it saves a real detour, like a cliff.
   */
  override getMoveDropDown(node: { x: number; y: number; z: number }, dir: { x: number; z: number }, neighbors: Array<{ y: number; cost: number }>) {
    const before = neighbors.length;
    (Movements.prototype as unknown as { getMoveDropDown: (this: unknown, n: unknown, d: unknown, out: unknown) => void }).getMoveDropDown.call(this, node, dir, neighbors);
    const max = (this as unknown as { maxDropDown: number }).maxDropDown;
    for (let i = before; i < neighbors.length; i++) if (node.y - neighbors[i]!.y > max) neighbors[i]!.cost += DIVE_COST;
  }

  /**
   * Stock version scans down to the world floor from every ledge (and under every node for the
   * "downward" move): ~80-200 lookups per node over a ravine or our sky arenas. With unbounded
   * water drops disabled, anything deeper than maxDropDown is rejected anyway, so stop there.
   */
  override getLandingBlock(node: { x: number; y: number; z: number }, dir: { x: number; z: number }) {
    const self = this as unknown as { getBlock(p: unknown, dx: number, dy: number, dz: number): { position?: { y: number }; liquid: boolean; safe: boolean; physical: boolean; name?: string }; maxDropDown: number };
    // pathfinder asks for every direction before checking there is a drop at all: no floor gap, no scan
    const under = self.getBlock(node, dir.x, -1, dir.z) as { physical: boolean; climbable?: boolean };
    if (under.physical && !under.climbable) return null as never; // a ladder below is a way down
    let land = self.getBlock(node, dir.x, -2, dir.z);
    // solid ground: at most maxDropDown (no fall damage); water: as far down as a dive is safe
    const floorY = node.y - MAX_DIVE - 1;
    while (land.position && land.position.y >= floorY) {
      const drop = node.y - land.position.y;
      if (land.liquid && land.safe) return (drop <= self.maxDropDown || this.safeDive(node.x + dir.x, land.position.y, node.z + dir.z, drop) ? land : null) as never;
      if (land.physical) return (drop <= self.maxDropDown ? self.getBlock(land.position, 0, 1, 0) : null) as never;
      if (!land.safe) return null as never;
      land = self.getBlock(land.position, 0, -1, 0);
    }
    return null as never;
  }

  /**
   * Is a `drop`-block fall into the water surface block at (x, y, z) safe? The server judges
   * fall damage from the positions we report each tick, so the water must be deep enough that
   * the last tick of the fall ends inside it rather than on the bottom, and wide enough that a
   * small miss still lands in water (3x3 at the surface, where a wall counts but a ledge doesn't).
   */
  private safeDive(x: number, y: number, z: number, drop: number): boolean {
    const self = this as unknown as { getBlock(p: unknown, dx: number, dy: number, dz: number): { name?: string; liquid: boolean } };
    const at = { x, y, z };
    const isWater = (dx: number, dy: number, dz: number) => { const b = self.getBlock(at, dx, dy, dz); return !!b && b.liquid && (b.name === 'water' || b.name === 'flowing_water'); };
    const solid = (dx: number, dy: number, dz: number) => !!(self.getBlock(at, dx, dy, dz) as { physical?: boolean } | null)?.physical;
    // every neighbour of the splash point is water or a wall rising above it (the cliff face we
    // fall beside); a dry ledge at water level is where a small miss would land
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (!isWater(dx, 0, dz) && !(solid(dx, 0, dz) && solid(dx, 1, dz))) return false;
    const need = Math.ceil(fallSpeedAfter(drop)) + 1;
    for (let d = 1; d < need; d++) if (!isWater(0, -d, 0)) return false;
    return true;
  }

  override getBlock(pos: { x: number; y: number; z: number } | null, dx: number, dy: number, dz: number) {
    if (!pos) return super.getBlock(pos as never, dx, dy, dz);
    const k = blockKey(pos.x + dx, pos.y + dy, pos.z + dz);
    let b = this.cache.get(k);
    if (b !== undefined) this.hits++;
    if (b === undefined) {
      this.misses++;
      const raw = super.getBlock(pos as never, dx, dy, dz) as { name?: string; physical: boolean; safe: boolean };
      // hurts to stand on or touch: neither a floor nor a passage (stock treats cactus as a floor)
      if (raw.name && STAND_HURT.has(raw.name)) { raw.physical = false; raw.safe = false; }
      // a wooden door or gate is a passage, not a wall: the controller opens it on the way (stock
      // only opens gates, and only when canOpenDoors, which upstream disables as unreliable)
      else if (isHandOpenable(raw.name)) { raw.physical = false; raw.safe = true; }
      b = raw; this.cache.set(k, b);
    }
    return b as ReturnType<InstanceType<typeof Movements>['getBlock']>;
  }
}

/** Highest dive into water we plan (blocks); deeper dives need very deep water anyway. */
const MAX_DIVE = 24;
/** Extra A* cost of a dive (about this many blocks of walking): see getMoveDropDown. */
const DIVE_COST = 12;
/** Vanilla fall speed (blocks/tick) after falling `h` blocks from rest: v = (v + 0.08) * 0.98. */
export function fallSpeedAfter(h: number): number {
  let v = 0, fallen = 0;
  while (fallen < h) { v = (v + 0.08) * 0.98; fallen += v; }
  return v;
}

/** Doors and gates a player opens by hand (iron ones need redstone). */
export const isHandOpenable = (name: string | undefined): boolean =>
  !!name && ((name.endsWith('_door') && name !== 'iron_door') || name.endsWith('_fence_gate'));

const STAND_HURT = new Set(['cactus', 'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'pointed_dripstone']);

/** Blocks that hurt, slow or trap a player standing in or against them. */
export const CONTACT_HAZARDS = ['cactus', 'sweet_berry_bush', 'magma_block', 'powder_snow', 'wither_rose', 'campfire', 'soul_campfire', 'soul_fire', 'pointed_dripstone'];

export function createMovements<M extends CachedMovements = CachedMovements>(bot: Bot, base?: M): M {
  const m = base ?? (new CachedMovements(bot) as M);
  m.canDig = false; // never grief while travelling
  m.allow1by1towers = false;
  m.scafoldingBlocks = [];
  m.allowParkour = true;
  m.allowSprinting = true;
  // measured to the landing block: 4 = a 3-block drop of the feet, the most without fall damage
  m.maxDropDown = 4;
  // Drops deeper than maxDropDown are only ever into water, and only when getLandingBlock's
  // safeDive check passes (wide and deep enough). Stock's version accepts any water, which planned
  // lethal jumps beside 1-wide pools.
  m.infiniteLiquidDropdownDistance = true;
  (m as unknown as { liquidCost: number }).liquidCost = 3; // prefer staying dry; swimming is slow
  m.allowEntityDetection = true;
  // stock avoid-list is fire, cobweb, lava; these also hurt on contact or trap you
  const reg = bot.registry.blocksByName;
  for (const name of CONTACT_HAZARDS) if (reg[name]) m.blocksToAvoid.add(reg[name]!.id);
  // brushing past a cactus or berry bush hurts too: make standing next to one expensive
  const hurtIds = new Set(['cactus', 'sweet_berry_bush'].map((n) => reg[n]?.id).filter((v): v is number => v !== undefined));
  m.exclusionAreasStep.push((block: { position: { x: number; y: number; z: number } }) => {
    const p = block.position;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      for (const dy of [0, 1]) {
        const b = m.getBlock(p as never, dx, dy, dz) as { type?: number } | null; // cached per search
        if (b && b.type !== undefined && hurtIds.has(b.type)) return 25;
      }
    }
    return 0;
  });
  return m;
}

/** Blocks a player throws down to pillar up or bridge with: common, cheap, and they don't fall. */
export const SCAFFOLD = ['dirt', 'coarse_dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'andesite', 'diorite', 'granite', 'tuff', 'blackstone', 'end_stone'];

/** One step of a work route: the feet cell, what to break first and what to place (on `ref`'s `face`). */
export interface WorkNode extends PathNode {
  toBreak: Array<[number, number, number]>;
  toPlace: Array<{ ref: [number, number, number]; face: [number, number, number]; jump: boolean }>;
}
export interface WorkPlan { status: PlanStatus; path: WorkNode[]; ms: number; visited: number; /** why the way it wanted was ruled out (someone's build), if it was */ ruledOut: string | null }

/**
 * Movements for travel that digs and places, as a player does when walking won't get there: out
 * of a pit, through a thin wall, up a short ledge, across a gap. `mustKeep(p)` names why a block
 * may not be broken (someone's build), or null. Digging costs what pathfinder charges for the
 * dig time with the best tool we carry, so stone by hand or obsidian are routes of last resort.
 */
class WorkMovements extends CachedMovements {
  private digMsByType = new Map<number, number>();
  private keep = new Map<number, string | null>();
  ruledOut: string | null = null;
  constructor(bot: Bot, private mustKeep: (p: Vec3) => string | null) { super(bot); }

  /** Is `block` someone's build (cached per search)? Records the first reason, for the failure. */
  keepReason(block: { position: Vec3 }): string | null {
    const p = block.position, k = blockKey(p.x, p.y, p.z);
    let r = this.keep.get(k);
    if (r === undefined) { r = this.mustKeep(p); this.keep.set(k, r); }
    if (r && !this.ruledOut) this.ruledOut = `${r} (${p.x} ${p.y} ${p.z})`;
    return r;
  }

  /** stock asks the pathfinder plugin (which we don't load) for the tool; the cost model is stock's */
  override safeOrBreak(blockIn: unknown, toBreak: Vec3[] = []): number {
    const block = blockIn as { position: Vec3; safe: boolean; physical: boolean; type: number; digTime: (...a: unknown[]) => number };
    const self = this as unknown as { exclusionStep(b: unknown): number; getNumEntitiesAt(p: Vec3, dx: number, dy: number, dz: number): number; entityCost: number; safeToBreak(b: unknown): boolean; digCost: number };
    let cost = self.exclusionStep(block) + self.getNumEntitiesAt(block.position, 0, 0, 0) * self.entityCost;
    if (block.safe) return cost;
    if (!self.safeToBreak(block)) return 100;
    toBreak.push(block.position);
    if (block.physical) cost += self.getNumEntitiesAt(block.position, 0, 1, 0) * self.entityCost;
    return cost + (1 + (3 * this.digMs(block)) / 1000) * self.digCost;
  }

  /** the fastest dig time with what we carry (or by hand) */
  private digMs(block: { type: number; digTime: (...a: unknown[]) => number }): number {
    let ms = this.digMsByType.get(block.type);
    if (ms !== undefined) return ms;
    const effects = (this.bot as Bot).entity.effects;
    ms = block.digTime(null, false, false, false, [], effects);
    for (const it of (this.bot as Bot).inventory.items()) {
      if (!/_(pickaxe|shovel|axe|hoe)$|^shears$/.test(it.name)) continue;
      ms = Math.min(ms, block.digTime(it.type, false, false, false, [], effects));
    }
    this.digMsByType.set(block.type, ms);
    return ms;
  }
}

export function createWorkMovements(bot: Bot, mustKeep: (p: Vec3) => string | null) {
  const m = createMovements(bot, new WorkMovements(bot, mustKeep));
  m.canDig = true;
  m.allow1by1towers = true;
  m.allowParkour = false; // each step is walked on its own; a jump across a gap is the walk planner's
  const reg = bot.registry.itemsByName;
  m.scafoldingBlocks = SCAFFOLD.map((n) => reg[n]?.id).filter((v): v is number => v !== undefined);
  m.placeCost = 2; // a block placed is a block spent
  m.exclusionAreasBreak.push((b: { position: Vec3 }) => (m.keepReason(b) ? 100 : 0));
  return m;
}

/**
 * Plan a route that may dig and place (createWorkMovements), time-sliced over ticks so the loop
 * keeps running. `from` is the feet position. One search; the caller replans after each step.
 */
export async function planWork(bot: Bot, from: Vec3, goal: PlanRequest['goal'], mustKeep: (p: Vec3) => string | null, timeoutMs = 3000): Promise<WorkPlan> {
  const m = createWorkMovements(bot, mustKeep);
  m.clearCollisionIndex();
  m.updateCollisionIndex();
  const p = from.floored();
  const b = bot.blockAt(p);
  const offset = b && from.y - p.y > 0.001 && bot.entity.onGround && !m.emptyBlocks.has(b.type) ? 1 : 0;
  const ctx = new AStar(new Move(p.x, p.y + offset, p.z, m.countScaffoldingItems(), 0), m, goal, timeoutMs, 15, -1);
  const t0 = performance.now();
  for (;;) {
    const r = ctx.compute() as { status: string; visitedNodes: number; path: Array<{ x: number; y: number; z: number; parkour: boolean; toBreak: Vec3[]; toPlace: Array<{ x: number; y: number; z: number; dx: number; dy: number; dz: number; jump?: boolean }> }> };
    if (r.status === 'partial') { await bot.waitForTicks(1); continue; }
    return {
      status: r.status as PlanStatus, ms: performance.now() - t0, visited: r.visitedNodes, ruledOut: m.ruledOut,
      path: r.path.map((n) => ({
        x: n.x, y: n.y, z: n.z, cx: n.x + 0.5, cz: n.z + 0.5, parkour: n.parkour,
        toBreak: n.toBreak.map((q) => [q.x, q.y, q.z] as [number, number, number]),
        toPlace: n.toPlace.map((q) => ({ ref: [q.x, q.y, q.z] as [number, number, number], face: [q.dx, q.dy, q.dz] as [number, number, number], jump: Boolean(q.jump) })),
      })),
    };
  }
}

export class Planner {
  private ctx: { compute(): { status: string; path: Array<{ x: number; y: number; z: number; parkour: boolean }>; visitedNodes: number; time: number }; tickTimeout: number } | null = null;
  private req: PlanRequest | null = null;
  private computeMs = 0;
  private startedAt = 0;
  private partial: PathNode[] | null = null;
  readonly movements: ReturnType<typeof createMovements>;

  /** Blocks we got stuck trying to step into for the current goal: plans route around them. */
  private avoided = new Set<number>();

  constructor(private bot: Bot) {
    this.movements = createMovements(bot);
    // stock calls this for every block a move passes through; 100 rules the move out
    this.movements.exclusionAreasStep.push((b: { position?: { x: number; y: number; z: number } }) => (b.position && this.avoided.size && this.avoided.has(blockKey(b.position.x, b.position.y, b.position.z)) ? 100 : 0));
  }

  /** Rule out stepping into (x, y, z) (feet) for later plans; returns false if already avoided. */
  avoid(x: number, y: number, z: number): boolean {
    const k = blockKey(x, y, z);
    if (this.avoided.has(k)) return false;
    if (this.avoided.size > 40) this.avoided.clear(); // a long follow: old spots are long behind us
    this.avoided.add(k); this.avoided.add(blockKey(x, y + 1, z));
    return true;
  }
  clearAvoided(): void { this.avoided.clear(); }

  get busy() { return this.ctx !== null; }
  get pendingKey() { return this.req?.goalKey ?? null; }

  /** Begin a new search from `from` (feet position); replaces any search in progress. */
  start(req: PlanRequest, from: Vec3): void {
    const p = from.floored();
    const b = this.bot.blockAt(p);
    // standing on a partial-height solid block (slab, path) counts as the block above
    const offset = b && from.y - p.y > 0.001 && this.bot.entity.onGround && !this.movements.emptyBlocks.has(b.type) ? 1 : 0;
    const startMove = new Move(p.x, p.y + offset, p.z, 0, 0);
    this.movements.clearBlockCache();
    this.movements.clearCollisionIndex();
    this.movements.updateCollisionIndex();
    this.ctx = new AStar(startMove, this.movements, req.goal, req.timeoutMs ?? 2500, 10, -1);
    this.req = req;
    this.computeMs = 0;
    this.partial = null;
    this.startedAt = performance.now();
  }

  cancel(): void { this.ctx = null; this.req = null; this.partial = null; }

  /** Best path found so far by an unfinished search (towards the node closest to the goal). */
  peek(): PathNode[] | null { return this.ctx ? this.partial : null; }
  get elapsedMs(): number { return this.ctx ? performance.now() - this.startedAt : 0; }

  /** Run up to `budgetMs` of search. Returns a result once finished, otherwise null. */
  step(budgetMs: number): PlanResult | null {
    if (!this.ctx || !this.req) return null;
    this.ctx.tickTimeout = budgetMs;
    const s = performance.now();
    const r = this.ctx.compute();
    this.computeMs += performance.now() - s;
    if (r.status === 'partial') { this.partial = r.path.map((n) => ({ x: n.x, y: n.y, z: n.z, cx: n.x + 0.5, cz: n.z + 0.5, parkour: n.parkour })); return null; }
    const result: PlanResult = {
      status: r.status as PlanStatus,
      path: r.path.map((n) => ({ x: n.x, y: n.y, z: n.z, cx: n.x + 0.5, cz: n.z + 0.5, parkour: n.parkour })),
      ms: performance.now() - this.startedAt,
      computeMs: this.computeMs,
      visited: r.visitedNodes,
      goalKey: this.req.goalKey,
      lookups: { hits: this.movements.hits, misses: this.movements.misses },
    };
    this.ctx = null;
    this.req = null;
    this.partial = null;
    return result;
  }
}

export { goals };
