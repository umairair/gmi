/**
 * Path planning: mineflayer-pathfinder's A* and terrain move generator (MIT), used as a library.
 * We do not load its plugin, so its executor never touches the controls; our controller is the
 * only writer. Search is time-sliced across physics ticks so planning never stalls the loop.
 */
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';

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
  private cache = new Map<string, unknown>();
  clearBlockCache() { this.cache.clear(); }
  override getBlock(pos: { x: number; y: number; z: number } | null, dx: number, dy: number, dz: number) {
    if (!pos) return super.getBlock(pos as never, dx, dy, dz);
    const k = `${pos.x + dx},${pos.y + dy},${pos.z + dz}`;
    let b = this.cache.get(k);
    if (b === undefined) { b = super.getBlock(pos as never, dx, dy, dz); this.cache.set(k, b); }
    return b as ReturnType<InstanceType<typeof Movements>['getBlock']>;
  }
}

export function createMovements(bot: Bot) {
  const m = new CachedMovements(bot);
  m.canDig = false; // never grief while travelling
  m.allow1by1towers = false;
  m.scafoldingBlocks = [];
  m.allowParkour = true;
  m.allowSprinting = true;
  // measured to the landing block: 4 = a 3-block drop of the feet, the most without fall damage
  m.maxDropDown = 4;
  // stock default allows any-height drops into water; a 1-block miss beside a narrow pool is lethal
  m.infiniteLiquidDropdownDistance = false;
  (m as unknown as { liquidCost: number }).liquidCost = 3; // prefer staying dry; swimming is slow
  m.allowEntityDetection = true;
  return m;
}

export class Planner {
  private ctx: { compute(): { status: string; path: Array<{ x: number; y: number; z: number; parkour: boolean }>; visitedNodes: number; time: number }; tickTimeout: number } | null = null;
  private req: PlanRequest | null = null;
  private computeMs = 0;
  private startedAt = 0;
  readonly movements: ReturnType<typeof createMovements>;

  constructor(private bot: Bot) {
    this.movements = createMovements(bot);
  }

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
    this.startedAt = performance.now();
  }

  cancel(): void { this.ctx = null; this.req = null; }

  /** Run up to `budgetMs` of search. Returns a result once finished, otherwise null. */
  step(budgetMs: number): PlanResult | null {
    if (!this.ctx || !this.req) return null;
    this.ctx.tickTimeout = budgetMs;
    const s = performance.now();
    const r = this.ctx.compute();
    this.computeMs += performance.now() - s;
    if (r.status === 'partial') return null;
    const result: PlanResult = {
      status: r.status as PlanStatus,
      path: r.path.map((n) => ({ x: n.x, y: n.y, z: n.z, cx: n.x + 0.5, cz: n.z + 0.5, parkour: n.parkour })),
      ms: performance.now() - this.startedAt,
      computeMs: this.computeMs,
      visited: r.visitedNodes,
      goalKey: this.req.goalKey,
    };
    this.ctx = null;
    this.req = null;
    return result;
  }
}

export { goals };
