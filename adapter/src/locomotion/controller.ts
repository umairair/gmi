/**
 * Locomotion controller: the single owner of movement keys and camera for one bot.
 *
 * Planning uses mineflayer-pathfinder's A* (see planner.ts). Execution is ours:
 *  - each decision simulates candidate inputs (aim N nodes ahead x sprint/sprint-jump/walk) with
 *    prismarine-physics and commits to the fastest safe one, so the bot cuts corners like a
 *    player, keeps momentum through drops and steps, and sprint-jumps only where it lands safely;
 *  - the camera is a smoothed "hand on a mouse": travel looks where it goes with a slight lead,
 *    attention can decouple the camera from travel (watching a teammate while walking);
 *  - context policy caps pace: arrival braking, hazards nearby, hunger, follow pace matching;
 *  - replans happen in the background while the current path keeps executing (no stop-and-think),
 *    with stuck/off-path detection and recovery.
 */
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { DEG, distToSegmentXZ, keysFor, pitchTo, springStepLinear, wrap, yawTo, canSprintWithFood, type Spring } from './motion.ts';
import { Planner, fallSpeedAfter, goals, isHandOpenable, type PathNode, type PlanResult } from './planner.ts';
import { applyCoast, applyDrive, applySwim, majorCollision, Simulator, STAND_EYE, stateWorld, type Body, type Drive, type JumpMode, type World, type BlockLike, type SwimDrive } from './sim.ts';
import { fixDismount, fixOwnAir, fixSprintPacket, isWaterAt, patchSwimming } from './physics-fix.ts';
import { Breath, type BreathStatus } from './breath.ts';
import { playStyle, type PlayStyle } from '../playstyle.ts';

export type Pace = 'walk' | 'sprint' | 'sprintJump';
export type LocoState = 'idle' | 'moving' | 'holding' | 'arrived' | 'failed';

export interface GoToOptions { range?: number; /** stop facing this entity */ face?: Entity | null; /** only x/z matter ("go to 100 200") */ xz?: boolean }
export interface FollowOptions { distance?: number; /** step back while facing them when closer than this (default 1.4: personal space; melee keeps a mob at arm's length) */ backoff?: number }

interface Intent {
  kind: 'goto' | 'follow';
  target: Vec3; // goal point (updated live for entities)
  entity: Entity | null; // moving target, if any
  range: number;
  face: Entity | null;
  xz?: boolean;
  backoff?: number;
}

interface Plan {
  path: PathNode[];
  careful: boolean[]; // hazard nearby: no sprint-jumping
  narrow: boolean[]; // hazard on both sides: walk
  goalKey: string;
  status: PlanResult['status'];
  goalAt: Vec3; // goal position this plan was computed for
}

interface Decision {
  drive: Drive;
  targetIndex: number; // path index the drive aims at
  predicted: Vec3[]; // simulated positions, tick by tick
  madeAtTick: number;
  fallback?: boolean; // not verified by simulation: move carefully
}

export interface LocoStats {
  decisions: number; simTicks: number; plans: number; replans: Record<string, number>;
  planMs: number[]; decisionMs: number[]; fallbacks: number; stuckRecoveries: number;
}

const CLIMBABLE = new Set(['ladder', 'vine', 'weeping_vines', 'twisting_vines', 'cave_vines', 'scaffolding']);
const DECISION_BUDGET_MS = 5;
const LOOKAHEADS = [18, 14, 10, 7, 5, 4, 3, 2, 1, 0];
/** Point to steer at: `lead` as seen from (x, z), rotated by `steer` rad, at most 5 blocks out. */
function steerAim(x: number, z: number, leadX: number, leadZ: number, steer: number): [number, number] {
  if (steer === 0) return [leadX, leadZ];
  const dx = leadX - x, dz = leadZ - z;
  const len = Math.hypot(dx, dz) || 1;
  const L = Math.min(len, 5) / len, c = Math.cos(steer), s = Math.sin(steer);
  return [x + (dx * c - dz * s) * L, z + (dx * s + dz * c) * L];
}
/** Heading offsets tried when weaving round obstacles in direct pursuit. */
const STEER_FAN = [15, 30, 45, 60].map((a) => (a * Math.PI) / 180);

const CONTACT_HURT = new Set(['cactus', 'sweet_berry_bush', 'fire', 'soul_fire', 'lava', 'campfire', 'soul_campfire', 'wither_rose', 'powder_snow']);
const HAZARD_NAMES = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'powder_snow', 'wither_rose', 'campfire', 'soul_campfire']);

export class Locomotion extends EventEmitter {
  state: LocoState = 'idle';
  private intent: Intent | null = null;
  private plan: Plan | null = null;
  private cursor = -1; // index of last reached path node
  private decision: Decision | null = null;
  private planner: Planner;
  private sim: Simulator;
  private cam: Spring;
  private pitch: Spring;
  /** the agent's play style: camera gains (on the spring) and planning budget per tick */
  private style: PlayStyle = playStyle();
  private tick = 0;
  private lastProgressTick = 0;
  private bestRemaining = Infinity;
  private stuckLevel = 0;
  private replanReason: string | null = null;
  private pendingPlanFor: Vec3 | null = null;
  private pendingFrom: Vec3 | null = null; // where the search started (feet)
  private retryAtTick = -1; // follow: replan after an unreachable moment
  private doorReadyTick = 0; // don't re-click a door while the server's update is in flight
  private targetHist: Array<{ t: number; p: Vec3 }> = [];
  private pace: Pace = 'sprintJump';
  private paceHoldUntil = 0;
  private attention: Entity | null = null;
  /** a point to look at while standing (a block being mined or a table being used); beats `attention` */
  private lookPoint: Vec3 | null = null;
  /** raw keys held by `drive` (no intent while set) */
  private manual: Body['control'] | null = null;
  private manualMayFall = false;
  private failCount = 0;
  private bestGoalDist = Infinity; // closest we've got to the goal across partial plans
  private partialStalls = 0;
  private pushTicks = 0;
  private guardTicks = 0;
  private stuckReplans = 0; // 'stuck' replans since we last got meaningfully closer to the goal
  private bestStuckGoalDist = Infinity;
  private direct: boolean | null = null; // follow: straight pursuit is currently safe
  private steer = 0; // follow: heading offset (rad) used to weave round trunks in direct pursuit
  private stall: { tick: number; d: number; seen: number } | null = null; // follow: direct pursuit progress check
  private noDirectUntil = -1; // follow: direct pursuit stalled (e.g. a wall between us): plan a path until then
  private noHop = false;
  private swim = { active: false, yawOff: 0, pitchOff: 0 };
  /** Breath reflex + air-source perception; higher layers read `breath.status()` and may tune `breath.setPolicy()`. */
  readonly breath = new Breath();
  private breathMode: BreathStatus['mode'] = 'free';
  private breathWorld: World | null = null; // follow: sprint-jumping is blocked (low leaves/branches); plain sprint instead
  private airPeakY = 0; // highest point of the current airborne phase (live) // final-approach ticks spent pressed against something
  private enabled = true;
  /** set to [] to emit 'decision' events with every candidate tried (diagnostics) */
  trace: Array<Record<string, unknown>> | null = null;
  private lastSimFail = '';
  readonly stats: LocoStats = { decisions: 0, simTicks: 0, plans: 0, replans: {}, planMs: [], decisionMs: [], fallbacks: 0, stuckRecoveries: 0 };

  constructor(private bot: Bot) {
    super();
    this.planner = new Planner(bot);
    this.sim = new Simulator(bot);
    this.cam = { angle: bot.entity?.yaw ?? 0, vel: 0, gains: this.style.camera };
    this.pitch = { angle: bot.entity?.pitch ?? 0, vel: 0 };
    // Let our camera model be the only rate limit on what the server sees.
    const phys = bot.physics as unknown as { yawSpeed: number; pitchSpeed: number };
    phys.yawSpeed = 60;
    phys.pitchSpeed = 60;
    // 1.13+ swimming for the live bot and every simulation (prismarine-physics lacks it)
    patchSwimming(bot.physics as never);
    fixSprintPacket(bot as never); // so the server (and other players) know when we sprint and swim
    fixDismount(bot as never); // so we know when we got out of a boat
    fixOwnAir(bot as never); // our air, not a nearby fish's
    this.onTick = this.onTick.bind(this);
    bot.on('physicsTick', this.onTick);
    bot.on('forcedMove', () => this.onForcedMove());
    // dying (or being kicked to the spawn) invalidates whatever we were doing
    bot.on('death', () => { if (this.intent) this.fail('died'); });
    bot.on('blockUpdate', (oldB: unknown, newB: unknown) => this.onBlockUpdate(oldB as BlockLike | null, newB as BlockLike | null));
  }

  /**
   * Server set our position. Usually a teleport; repeated corrections in one spot mean the server
   * rejects our moves (1.21 refuses moves that collide with blocks), so push out of any block.
   */
  private forcedMoves: number[] = [];
  private lastPos: Vec3 | null = null;
  /** the lava reflex: in lava now, and the last spot we stood on dry ground (its fallback exit) */
  private inLava = false;
  private lavaSince = 0;
  private lastDry: Vec3 | null = null;
  private onForcedMove(): void {
    const e = this.bot.entity;
    if (this.forcedMoves.length >= 2) this.emit('forced', { from: this.lastPos?.toArray().map((v) => +v.toFixed(3)), to: e.position.toArray().map((v) => +v.toFixed(3)), onGround: e.onGround });
    this.cam.angle = e.yaw; this.cam.vel = 0; this.pitch.angle = e.pitch; this.pitch.vel = 0;
    this.forcedMoves.push(this.tick);
    this.forcedMoves = this.forcedMoves.filter((t) => this.tick - t < 40);
    if (this.forcedMoves.length >= 3) {
      const moved = this.depenetrate();
      this.emit('rubber_band', { count: this.forcedMoves.length, pushed: moved });
      this.decision = null;
    }
    if (this.intent && this.forcedMoves.length === 1) this.requestReplan('teleported');
  }

  /** Resolve a small overlap between our hitbox and solid blocks by the shortest horizontal push. */
  private depenetrate(): boolean {
    const p = this.bot.entity.position;
    const hw = 0.3, h = 1.8;
    let px = 0, pz = 0;
    for (let bx = Math.floor(p.x - hw); bx <= Math.floor(p.x + hw); bx++)
      for (let by = Math.floor(p.y); by <= Math.floor(p.y + h - 1e-6); by++)
        for (let bz = Math.floor(p.z - hw); bz <= Math.floor(p.z + hw); bz++) {
          const b = this.bot.blockAt(new Vec3(bx, by, bz), false) as unknown as BlockLike | null;
          if (!b || b.boundingBox !== 'block') continue;
          for (const sh of b.shapes) {
            const [x0, y0, z0, x1, y1, z1] = [bx + sh[0]!, by + sh[1]!, bz + sh[2]!, bx + sh[3]!, by + sh[4]!, bz + sh[5]!];
            if (p.y + h <= y0 || p.y >= y1) continue;
            const ox = Math.min(p.x + hw - x0, x1 - (p.x - hw));
            const oz = Math.min(p.z + hw - z0, z1 - (p.z - hw));
            if (ox <= 0 || oz <= 0) continue;
            if (ox < oz) px += (p.x < (x0 + x1) / 2 ? -1 : 1) * (ox + 0.002);
            else pz += (p.z < (z0 + z1) / 2 ? -1 : 1) * (oz + 0.002);
          }
        }
    if (!px && !pz) return false;
    if (Math.abs(px) > 0.4 || Math.abs(pz) > 0.4) return false; // deeply inside: not ours to fix
    p.x += px; p.z += pz;
    this.bot.entity.velocity.x = 0; this.bot.entity.velocity.z = 0;
    return true;
  }

  // ---- public API -------------------------------------------------------------------------

  goTo(target: Vec3, opts: GoToOptions = {}): void {
    this.setIntent({ kind: 'goto', target: target.clone(), entity: null, range: opts.range ?? 1, face: opts.face ?? null, xz: opts.xz });
  }

  /** Walk up to a (possibly moving) entity and stop at a comfortable distance facing it. */
  approach(entity: Entity, opts: { distance?: number } = {}): void {
    this.setIntent({ kind: 'goto', target: entity.position.clone(), entity, range: opts.distance ?? 2.6, face: entity });
  }

  follow(entity: Entity, opts: FollowOptions = {}): void {
    this.setIntent({ kind: 'follow', target: entity.position.clone(), entity, range: opts.distance ?? 3, face: entity, backoff: opts.backoff });
  }

  stop(): void {
    this.manual = null;
    this.intent = null;
    this.plan = null;
    this.decision = null;
    this.planner.cancel();
    this.state = 'idle';
    this.releaseKeys();
  }

  /**
   * Who to look at when not travelling (or while walking close by). flick: turn to them with the
   * quick profile (someone just spoke to us), as a player flicks the mouse round to a voice.
   */
  attend(entity: Entity | null, flick = false): void {
    this.attention = entity;
    if (flick && entity) this.cam.flick = 10;
  }

  /**
   * Hold these movement keys every tick (a program's raw input, A11), relative to where the camera
   * faces, until `drive(null)` or a new intent. The fall guard still applies: a key set that would
   * take us into lava, against a hazard or off a drop of more than 3 blocks is released (emits
   * 'guard' with chosen 'manual_release'); breath still outranks it. `mayFall` lifts the guard
   * for this key set (stepping off a tower to glide with an elytra).
   */
  drive(keys: Partial<Body['control']> | null, opts: { mayFall?: boolean } = {}): void {
    this.manualMayFall = Boolean(keys && opts.mayFall);
    if (keys) { this.intent = null; this.plan = null; this.decision = null; this.planner.cancel(); this.state = 'holding'; }
    else if (this.manual) { this.releaseKeys(); this.state = 'idle'; }
    this.manual = keys ? { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...keys } : null;
  }

  /** Look at a point while not travelling (the block we are mining, the table we use); null to release. */
  lookAt(point: Vec3 | null): void { this.lookPoint = point ? point.clone() : null; }

  /** Alert (a fight is on): the camera turns with the faster threat profile until cleared. */
  setAlert(on: boolean): void { this.cam.alert = on; }

  /** Play style (playstyle.ts): camera gains and planning budget; takes effect on the next tick. */
  setPlayStyle(style: PlayStyle): void { this.style = style; this.cam.gains = style.camera; }

  destroy(): void {
    this.stop();
    this.enabled = false;
    this.bot.removeListener('physicsTick', this.onTick);
  }

  get currentPace(): Pace { return this.pace; }
  private get ent() { return this.bot.entity as unknown as { isInWater: boolean; isCollidedHorizontally: boolean }; }
  get pathLength(): number { return this.plan ? this.plan.path.length - this.cursor - 1 : 0; }

  // ---- intent and planning ----------------------------------------------------------------

  private manualTick(keys: Body['control']): void {
    this.idleLook();
    const yaw = this.bot.entity.yaw;
    if (!this.manualMayFall && Object.values(keys).some(Boolean) && this.danger(keys, 3, yaw, null)) {
      this.releaseKeys();
      this.guardTicks++;
      this.emit('guard', { chosen: 'manual_release' });
      return;
    }
    for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const) this.bot.setControlState(k, keys[k]);
  }

  private setIntent(intent: Intent): void {
    this.manual = null;
    this.intent = intent;
    this.plan = null;
    this.decision = null;
    this.cursor = -1;
    this.failCount = 0;
    this.bestGoalDist = Infinity;
    this.partialStalls = 0;
    this.pushTicks = 0;
    this.stuckReplans = 0;
    this.bestStuckGoalDist = Infinity;
    this.stuckLevel = 0;
    this.bestRemaining = Infinity;
    this.lastProgressTick = this.tick;
    this.targetHist = [];
    this.direct = null;
    this.steer = 0; this.noHop = false;
    this.swim.active = false; // a new goal starts from scratch
    this.planner.clearAvoided();
    this.state = 'moving';
    this.requestReplan('new_goal');
  }

  private requestReplan(reason: string): void {
    this.replanReason = reason;
  }

  private startPlan(): void {
    const it = this.intent!;
    const t = this.goalPoint();
    // following someone up or down a ladder or stairs: a 3D "near" would count them as reached while
    // they're straight above us, so we'd wait at the foot instead of climbing right behind
    const offLevel = Math.abs(t.y - this.bot.entity.position.y) > 1.5;
    const range = it.kind === 'follow' ? (offLevel ? 1 : Math.max(1, it.range - 1)) : Math.max(0.5, it.range - 0.5);
    const goal = it.xz ? new goals.GoalXZ(Math.floor(t.x), Math.floor(t.z)) : new goals.GoalNear(t.x, t.y, t.z, range);
    const key = `${Math.floor(t.x)},${Math.floor(t.y)},${Math.floor(t.z)}:${range}`;
    this.planner.start({ goal, goalKey: key, timeoutMs: 2500 }, this.bot.entity.position);
    this.pendingPlanFor = t.clone();
    this.pendingFrom = this.bot.entity.position.clone();
    const reason = this.replanReason ?? 'unknown';
    this.stats.replans[reason] = (this.stats.replans[reason] ?? 0) + 1;
    this.emit('plan_start', { reason, goal: t });
    this.replanReason = null;
  }

  private acceptPlan(r: PlanResult): void {
    this.stats.plans++;
    this.stats.planMs.push(r.computeMs);
    const goalAt = this.pendingPlanFor ?? this.goalPoint();
    this.pendingPlanFor = null;
    this.emit('plan', { status: r.status, nodes: r.path.length, ms: +r.ms.toFixed(1), computeMs: +r.computeMs.toFixed(1), visited: r.visited, lookups: r.lookups, path: this.trace ? r.path.map((n) => [n.x, n.y, n.z, n.parkour ? 1 : 0]) : undefined });
    if (r.status === 'noPath' && r.path.length === 0) {
      this.failCount++;
      // a moving teammate may be unreachable for a moment (mid-air, round a corner): keep trying
      // for a few seconds before giving up; a fixed goal fails at once
      const it = this.intent;
      if (it?.entity && it.kind === 'follow' && this.failCount < 6) { this.retryAtTick = this.tick + 20; return; }
      if (this.failCount >= 3 || !this.plan) return this.fail('no_path');
      return;
    }
    const world = this.sim.world;
    const path = this.withStart(this.fixDiagonals(r.path));
    const careful = path.map((n) => this.isCareful(world, n));
    const narrow = path.map((n, i) => this.isNarrow(world, n, path[i + 1] ?? path[i - 1] ?? n));
    this.plan = { path, careful, narrow, goalKey: r.goalKey, status: r.status, goalAt };
    this.cursor = this.closestCursor(path);
    this.decision = null;
    this.bestRemaining = Infinity;
    if (r.status === 'success') this.failCount = 0;
  }

  /**
   * Pathfinder allows a diagonal step when only one side cell is free; no body can make that move
   * without scraping the corner. Route such steps through the free side cell.
   */
  private fixDiagonals(path: PathNode[]): PathNode[] {
    const out: PathNode[] = [];
    const start = this.bot.entity.position.floored();
    let prev: { x: number; y: number; z: number } = { x: start.x, y: Math.floor(this.bot.entity.position.y + 0.01), z: start.z };
    for (const n of path) {
      if (n.x !== prev.x && n.z !== prev.z && n.y === prev.y && Math.abs(n.x - prev.x) === 1 && Math.abs(n.z - prev.z) === 1) {
        const a: PathNode = { x: n.x, y: n.y, z: prev.z, cx: n.x + 0.5, cz: prev.z + 0.5, parkour: false };
        const b: PathNode = { x: prev.x, y: n.y, z: n.z, cx: prev.x + 0.5, cz: n.z + 0.5, parkour: false };
        const okA = this.standable(a), okB = this.standable(b);
        if (!(okA && okB)) {
          if (okA) out.push(a); else if (okB) out.push(b);
        }
      }
      out.push(n);
      prev = n;
    }
    return out;
  }

  /**
   * Pathfinder's path omits the block the search started from. Keep it as node 0 so that when
   * momentum carried us off it while the plan was computed, the executor walks back to the
   * route (instead of cutting a corner into whatever made us replan).
   */
  private withStart(path: PathNode[]): PathNode[] {
    const from = this.pendingFrom;
    const first = path[0];
    if (!from || !first) return path;
    const s = this.nodeAt(from);
    const now = this.nodeAt(this.bot.entity.position);
    if (now.x === s.x && now.z === s.z && now.y === s.y) return path; // still where we planned from
    if (s.x === first.x && s.z === first.z && s.y === first.y) return path;
    if (Math.abs(s.x - first.x) > 1 || Math.abs(s.z - first.z) > 1 || Math.abs(s.y - first.y) > 1) return path;
    if (!this.bot.entity.onGround || !this.standable(s)) return path;
    return [s, ...path];
  }

  private nodeAt(p: Vec3): PathNode {
    const x = Math.floor(p.x), y = Math.floor(p.y + 0.01), z = Math.floor(p.z);
    return { x, y, z, cx: x + 0.5, cz: z + 0.5, parkour: false };
  }

  private adoptPartial(path: PathNode[]): void {
    const world = this.sim.world;
    // drop the last few nodes: the frontier of an unfinished search is the least trustworthy part
    const p = this.withStart(this.fixDiagonals(path.slice(0, path.length - 3)));
    this.plan = {
      path: p, careful: p.map((n) => this.isCareful(world, n)), narrow: p.map((n, i) => this.isNarrow(world, n, p[i + 1] ?? p[i - 1] ?? n)),
      goalKey: this.planner.pendingKey ?? '', status: 'timeout', goalAt: this.pendingPlanFor ?? this.goalPoint(),
    };
    this.cursor = this.closestCursor(p);
    this.decision = null;
    this.emit('plan_partial', { nodes: p.length });
  }

  /** Where are we along a freshly planned path? Index of the last node already behind us. */
  private closestCursor(path: PathNode[]): number {
    const p = this.bot.entity.position;
    let best = -1, bestD = 1.5; // must be within 1.5 blocks to count as "on" a node
    for (let i = 0; i < Math.min(path.length, 8); i++) {
      const n = path[i]!;
      const d = Math.hypot(n.cx - p.x, n.cz - p.z) + Math.abs(n.y - p.y) * 0.5;
      if (d < bestD) { bestD = d; best = i; }
    }
    // the closest node counts as reached only if we're basically on it
    if (best >= 0 && bestD > 0.6) best--;
    return best;
  }

  private goalPoint(): Vec3 {
    const it = this.intent!;
    if (!it.entity) return it.target;
    const p = this.grounded(it.entity.position);
    if (it.kind === 'follow') {
      // lead a moving target a little so we path to where it's going
      const v = this.targetVelocity();
      const lead = Math.min(12, Math.hypot(v.x, v.z) > 0.05 ? 8 : 0);
      const ahead = new Vec3(p.x + v.x * lead, p.y, p.z + v.z * lead);
      const b = this.bot.blockAt(ahead.offset(0, -0.5, 0));
      return b && b.boundingBox === 'block' ? ahead : p.clone();
    }
    return p.clone();
  }

  /** Someone mid-jump or mid-fall: plan to where they will land (ground or water below them). */
  private grounded(p: Vec3): Vec3 {
    const w = this.sim.world;
    for (let y = Math.floor(p.y); y > p.y - 40; y--) {
      const b = w.getBlock(new Vec3(Math.floor(p.x), y, Math.floor(p.z)));
      if (!b) break;
      if (b.name === 'water' || b.name === 'flowing_water') return new Vec3(p.x, y, p.z);
      if (b.boundingBox === 'block') return y + 1 >= p.y - 0.01 ? p.clone() : new Vec3(p.x, y + 1, p.z);
    }
    return p.clone();
  }

  private targetVelocity(): Vec3 {
    const h = this.targetHist;
    if (h.length < 2) return new Vec3(0, 0, 0);
    const a = h[0]!, b = h[h.length - 1]!;
    const dt = b.t - a.t;
    return dt > 0 ? b.p.minus(a.p).scaled(1 / dt) : new Vec3(0, 0, 0); // blocks per tick
  }

  private fail(reason: string): void {
    this.emit('failed', reason);
    this.intent = null;
    this.plan = null;
    this.decision = null;
    this.planner.cancel();
    this.state = 'failed';
    this.releaseKeys();
  }

  private isCareful(world: World, n: PathNode): boolean {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 0; dy++) {
        const b = world.getBlock(new Vec3(n.x + dx, n.y + dy, n.z + dz));
        if (b && HAZARD_NAMES.has(b.name)) return true;
      }
      if ((dx || dz) && this.dropDepth(world, n.x + dx, n.y, n.z + dz) >= 4) return true;
    }
    return false;
  }

  private isNarrow(world: World, n: PathNode, next: PathNode): boolean {
    const dx = Math.sign(next.x - n.x), dz = Math.sign(next.z - n.z);
    if (dx && dz) return false; // diagonal moves aren't bridges
    const side = dx ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
    const bad = side.filter(([sx, sz]) => {
      const x = n.x + sx!, z = n.z + sz!;
      const floor = world.getBlock(new Vec3(x, n.y - 1, z));
      return (floor && HAZARD_NAMES.has(floor.name)) || this.dropDepth(world, x, n.y, z) >= 4;
    });
    return bad.length === 2;
  }

  private dropDepth(world: World, x: number, y: number, z: number): number {
    for (let d = 0; d < 6; d++) {
      const b = world.getBlock(new Vec3(x, y - 1 - d, z));
      if (b && (b.boundingBox === 'block' || b.name === 'water')) return d;
    }
    return 6;
  }

  private onBlockUpdate(oldB: BlockLike | null, newB: BlockLike | null): void {
    if (!this.plan || !oldB || !newB || oldB.type === newB.type) return;
    // only changes that affect walking matter (grass spreading/decaying, crops growing don't)
    const walk = (b: BlockLike) => `${b.boundingBox}:${HAZARD_NAMES.has(b.name)}:${b.name === 'water'}:${JSON.stringify(b.shapes)}`;
    if (walk(oldB) === walk(newB)) return;
    const p = oldB.position;
    const path = this.plan.path;
    for (let i = Math.max(0, this.cursor); i < Math.min(path.length, this.cursor + 40); i++) {
      const n = path[i]!;
      if (Math.abs(n.x - p.x) <= 1 && Math.abs(n.z - p.z) <= 1 && p.y >= n.y - 1 && p.y <= n.y + 2) {
        this.emit('block_changed', { pos: [p.x, p.y, p.z], from: oldB.name, to: newB.name });
        this.requestReplan('block_changed');
        this.decision = null;
        return;
      }
    }
  }

  // ---- the tick ---------------------------------------------------------------------------

  /** Fail-safe wrapper: a controller bug must release the keys, not crash the bot or keep running. */
  /**
   * Open a closed wooden door or gate on the next few path nodes once it's within reach, like a
   * player clicking it on the way through. The camera is left alone (it already looks down the
   * path), so the controller stays the only camera writer.
   */
  private doorTick(): void {
    const path = this.plan?.path;
    if (!path || this.tick < this.doorReadyTick) return;
    const eye = this.bot.entity.position.offset(0, STAND_EYE, 0);
    for (let i = Math.max(0, this.cursor); i < Math.min(path.length, this.cursor + 4); i++) {
      const n = path[i]!;
      for (const dy of [0, 1]) {
        const b = this.bot.blockAt(new Vec3(n.x, n.y + dy, n.z));
        if (!b || !isHandOpenable(b.name) || (b.getProperties() as { open?: boolean }).open) continue;
        if (eye.distanceTo(b.position.offset(0.5, 0.5, 0.5)) > 3.2) continue;
        this.useBlock(b);
        this.doorReadyTick = this.tick + 8;
        this.emit('door', { pos: [b.position.x, b.position.y, b.position.z], name: b.name });
        return;
      }
    }
  }

  /** Right-click a block without mineflayer's built-in lookAt (which would snap our camera). */
  private useBlock(b: NonNullable<ReturnType<Bot['blockAt']>>): void {
    const bot = this.bot as unknown as { lookAt: Bot['lookAt'] };
    const lookAt = bot.lookAt;
    bot.lookAt = (async () => {}) as Bot['lookAt'];
    this.bot.swingArm('right');
    void this.bot.activateBlock(b).catch(() => {}).finally(() => { bot.lookAt = lookAt; });
  }

  private onTick(): void {
    try { this.tickInner(); } catch (err) {
      this.emit('error_tick', { message: (err as Error).message });
      try { this.fail('internal_error'); } catch { this.releaseKeys(); }
    }
  }

  private tickInner(): void {
    if (!this.enabled || !this.bot.entity) return;
    this.tick++;
    this.sim.reset();
    const e = this.bot.entity;
    this.lastPos = e.position.clone();
    // ladders cap the fall speed and reset fall distance, like water and ground
    this.airPeakY = e.onGround || this.ent.isInWater || this.onClimbable() ? e.position.y : Math.max(this.airPeakY, e.position.y);
    // breath is a reflex: it outranks whatever we were asked to do, and works with no task at all
    if (this.breathTick()) return;
    if (this.lavaTick()) return;
    const it = this.intent;
    if (!it && this.manual) { this.manualTick(this.manual); return; }
    if (!it) { this.idleLook(); return; }

    if (it.entity) {
      if (!it.entity.isValid && !(this.bot.entities[it.entity.id])) return this.fail('target_lost');
      this.targetHist.push({ t: this.tick, p: it.entity.position.clone() });
      if (this.targetHist.length > 6) this.targetHist.shift();
    }

    // planning (time-sliced)
    if (this.replanReason && !this.planner.busy) this.startPlan();
    if (this.planner.busy) {
      // nothing else to do while standing still, so think harder; stay light while moving
      const moving = Math.hypot(this.bot.entity.velocity.x, this.bot.entity.velocity.z) > 0.02 || !!this.plan;
      const r = this.planner.step(moving ? this.style.planBudgetMs.moving : this.style.planBudgetMs.idle);
      if (r) this.acceptPlan(r);
      if (!this.intent) return; // failed
      // A long search: set off along the best partial route instead of standing still; the full
      // plan replaces it seamlessly when it lands.
      if (!r && !this.plan && this.planner.elapsedMs > 200) {
        const partial = this.planner.peek();
        if (partial && partial.length >= 6) this.adoptPartial(partial);
      }
    }

    this.doorTick();

    const me = this.bot.entity.position;
    const goal = this.goalPoint();
    const dist = Math.hypot(goal.x - me.x, goal.z - me.z);
    const dy = goal.y - me.y;

    // in the water with a goal under the surface: swim for it (3D, with breath management)
    if (this.swimWanted(it.entity?.position ?? goal)) return this.swimTick(goal);
    if (this.swim.active) {
      // back to walking/paddling: plan afresh from here (the old plan predates the swim)
      this.swim.active = false; this.plan = null; this.decision = null; this.direct = null;
      if (!this.planner.busy) this.requestReplan('swim_end');
      this.emit('swim', { active: false });
    }

    // follow: match pace, keep a comfortable gap, pursue directly when the way is clear
    if (it.kind === 'follow') {
      const tgt = it.entity!.position;
      const d = Math.hypot(tgt.x - me.x, tgt.z - me.z);
      const v = this.targetVelocity();
      const vt = Math.hypot(v.x, v.z) * 20;
      const ahead = new Vec3(tgt.x + v.x * 10, tgt.y, tgt.z + v.z * 10);
      const dAhead = Math.hypot(ahead.x - me.x, ahead.z - me.z);
      const levelish = Math.abs(tgt.y - me.y) < 1.5;
      if (this.state === 'holding') {
        if (d < it.range + 1.6 && dAhead < it.range + 0.8 && Math.abs(tgt.y - me.y) < 2.5) return this.holdTick(it.entity!, d);
        this.state = 'moving';
      } else if (d <= it.range && vt < 1.0 && levelish && this.bot.entity.onGround) {
        this.state = 'holding';
        this.plan = null; this.decision = null; this.planner.cancel(); this.direct = null; this.steer = 0; this.noHop = false;
        return this.holdTick(it.entity!, d);
      }
      this.state = 'moving';
      if (d < it.range - 0.6 && levelish) return this.holdTick(it.entity!, d); // let them get ahead
      this.pace = this.choosePace(dist);
      // pursuit that never closes in on a slow target (sliding along a wall, flipping between
      // direct and a path round it): after 2 s without getting 0.75 blocks closer, commit to
      // the planned path for 5 s
      const st = this.stall;
      if (!st || this.tick - st.seen > 2 || d < st.d - 0.75 || vt > 1.5) this.stall = { tick: this.tick, d, seen: this.tick };
      else if (this.tick - st.tick > 40 && d > it.range + 1 && this.tick >= this.noDirectUntil) {
        this.stall = null; this.noDirectUntil = this.tick + 100;
        this.emit('mode', { direct: false, why: 'stalled' });
      } else st.seen = this.tick;
      if (this.tick < this.noDirectUntil) this.direct = false;
      else if (this.direct === null || this.tick % 2 === 0) {
        const was = this.direct;
        this.direct = this.directClear(it.entity!, d);
        if (was !== this.direct) this.emit('mode', { direct: this.direct, why: this.lastSimFail });
      }
      if (this.direct) {
        if (this.plan || this.planner.busy) { this.plan = null; this.decision = null; this.planner.cancel(); this.replanReason = null; }
        return this.directTick(it.entity!, d);
      }
      // replan when the target has drifted from where we planned to
      if (this.plan && !this.planner.busy && !this.replanReason && this.plan.goalAt.distanceTo(goal) > 2.5 && this.tick % 5 === 0) this.requestReplan('target_moved');
      if (!this.plan && !this.planner.busy && !this.replanReason && this.tick >= this.retryAtTick) this.requestReplan('resume_follow');
    } else {
      // arrival for goto / approach
      const reach = it.entity ? it.entity.position : it.target;
      const dd = Math.hypot(reach.x - me.x, reach.z - me.z);
      if (dd <= it.range && (it.xz || Math.abs(reach.y - me.y) < 1.6) && (this.bot.entity.onGround || this.ent.isInWater)) return this.arrive();
      if (it.entity && this.plan && !this.planner.busy && !this.replanReason && this.plan.goalAt.distanceTo(goal) > 2 && this.tick % 5 === 0) this.requestReplan('target_moved');
    }

    if (!this.plan) { this.waitingTick(goal); return; }
    this.updateCursor();
    if (this.cursor >= this.plan.path.length - 1) {
      // end of this plan; partial plans continue, complete plans finish in the arrival check above
      if (this.plan.status !== 'success' && !this.planner.busy && !this.replanReason) {
        // a partial plan ran out: only keep trying while each one gets us meaningfully closer
        const gd = Math.hypot(goal.x - me.x, goal.z - me.z) + Math.abs(dy);
        if (gd < this.bestGoalDist - 1) { this.bestGoalDist = gd; this.partialStalls = 0; }
        else if (++this.partialStalls >= 2) return this.fail('unreachable');
        this.requestReplan('path_end');
      } else if (it.entity) { if (!this.planner.busy && !this.replanReason) this.requestReplan('path_end'); }
      else if (dist > it.range + 1.5 || (!it.xz && Math.abs(dy) > 2)) { if (!this.planner.busy && !this.replanReason) this.requestReplan('path_end'); }
      this.finalApproach(goal);
      return;
    }
    this.checkStuck();
    if (!this.intent) return; // gave up
    this.pace = this.choosePace(dist);
    this.executePath(goal);
  }

  private updateCursor(): void {
    const plan = this.plan!;
    const p = this.bot.entity.position;
    const path = plan.path;
    // Progress = the furthest path segment we're alongside. The executor cuts corners and runs
    // beside node centres, so "standing on a node block" is the wrong test.
    let bestK = -2, bestD = 1.3;
    let ax = p.x, az = p.z;
    // In water, a step up (climbing out) is passed only by standing on it: bobbing beside it
    // lines us up with the next segment in XZ, and aiming past the exit pushes into the bank
    // (natural hillside: stuck in a cave pool under a 2-high bank).
    let wetCap = Infinity;
    if (this.ent.isInWater) {
      // the cursor may already be past the exit (it advanced while we fell in beside it)
      const fx = Math.floor(p.x), fz = Math.floor(p.z);
      while (this.cursor > 0) {
        const c = path[this.cursor]!, prev = path[this.cursor - 1]!;
        if (c.y <= prev.y || p.y >= c.y - 0.4 || (c.x === fx && c.z === fz)) break;
        this.cursor--; this.decision = null;
      }
    }
    if (this.ent.isInWater) for (let m = Math.max(1, this.cursor + 1); m < path.length; m++) if (path[m]!.y > path[m - 1]!.y) { wetCap = m - 1; break; }
    for (let k = Math.max(0, this.cursor); k < Math.min(path.length - 1, this.cursor + 24); k++) {
      const a = path[k]!, b = path[k + 1]!;
      if (p.y < Math.min(a.y, b.y) - 0.8 || p.y > Math.max(a.y, b.y) + 1.7) continue;
      const d = distToSegmentXZ(p.x, p.z, a.cx, a.cz, b.cx, b.cz);
      if (d <= bestD + 0.25) { // prefer later segments when about equally close
        const dx = b.cx - a.cx, dz = b.cz - a.cz;
        const len2 = dx * dx + dz * dz;
        const t = len2 > 0 ? ((p.x - a.cx) * dx + (p.z - a.cz) * dz) / len2 : 1;
        bestK = t >= 0.5 ? k + 1 : k; bestD = Math.min(bestD, d);
      }
      void ax; void az;
    }
    bestK = Math.min(bestK, wetCap);
    // exactly on a node block also counts
    const fx = Math.floor(p.x), fz = Math.floor(p.z);
    for (let i = Math.min(path.length - 1, this.cursor + 24); i > this.cursor && i > bestK; i--) {
      const n = path[i]!;
      if (n.x === fx && n.z === fz && p.y >= n.y - 0.7 && p.y <= n.y + 1.6) { bestK = i; break; }
    }
    if (bestK > this.cursor) { this.cursor = bestK; this.lastProgressTick = this.tick; this.stuckLevel = 0; }
    // off path? (fell, got pushed, knocked back). Measured against the next stretch of path,
    // since the executor deliberately cuts corners between nodes.
    let off = Infinity, lowY = Infinity;
    for (let i = Math.max(0, this.cursor); i < Math.min(plan.path.length - 1, this.cursor + 12); i++) {
      const a = plan.path[i]!, b = plan.path[i + 1]!;
      off = Math.min(off, distToSegmentXZ(p.x, p.z, a.cx, a.cz, b.cx, b.cz));
      lowY = Math.min(lowY, a.y, b.y);
    }
    if (plan.path.length === 1) { const a = plan.path[0]!; off = Math.hypot(p.x - a.cx, p.z - a.cz); lowY = a.y; }
    if ((off > 2.5 || p.y < lowY - 2.5) && !this.replanReason && !this.planner.busy) this.requestReplan('off_path');
  }

  private remainingLength(fromIndex: number): number {
    const path = this.plan!.path;
    const p = this.bot.entity.position;
    let len = 0;
    let px = p.x, pz = p.z;
    for (let i = Math.max(0, fromIndex); i < path.length; i++) {
      const n = path[i]!;
      len += Math.hypot(n.cx - px, n.cz - pz);
      px = n.cx; pz = n.cz;
    }
    return len;
  }

  private farmlandAt = { tick: -100, near: false };
  /** farmland within 4 blocks at our feet level or just below (checked every 5 ticks) */
  private nearFarmland(): boolean {
    if (this.tick - this.farmlandAt.tick < 5) return this.farmlandAt.near;
    const c = this.bot.entity.position.floored();
    let near = false;
    for (let dx = -4; dx <= 4 && !near; dx++) for (let dz = -4; dz <= 4 && !near; dz++) for (const dy of [-1, 0]) if (this.bot.blockAt(c.offset(dx, dy, dz))?.name === 'farmland') { near = true; break; }
    this.farmlandAt = { tick: this.tick, near };
    return near;
  }

  private choosePace(goalDist: number): Pace {
    const it = this.intent!;
    const food = this.bot.food;
    let want: Pace;
    if (it.kind === 'follow') {
      const tgt = it.entity!;
      const d = Math.hypot(tgt.position.x - this.bot.entity.position.x, tgt.position.z - this.bot.entity.position.z);
      const v = this.targetVelocity();
      const vt = Math.hypot(v.x, v.z) * 20; // blocks/s
      const desired = vt + 1.1 * (d - it.range);
      want = desired > 6.2 || d > 12 ? 'sprintJump' : desired > 4.6 || d > 7 ? 'sprint' : 'walk';
    } else {
      const remaining = this.remainingLength(this.cursor + 1);
      // a sprint stops within ~0.35 blocks once W is released, so run right up to the goal;
      // finalApproach releases at the coasting distance
      want = remaining > 6 ? 'sprintJump' : remaining > 1.2 ? 'sprint' : 'walk';
      if (it.face && remaining < 4) want = 'sprint';
      void goalDist;
    }
    // landing from a jump tramples farmland: a player crossing a field doesn't hop
    if (want === 'sprintJump' && this.nearFarmland()) want = 'sprint';
    // energy: no sprinting at <= 6 food (vanilla rule); conserve when low and nothing to eat
    if (!canSprintWithFood(food)) want = 'walk';
    else if (food < 12 && want === 'sprintJump' && !this.hasFood()) want = 'sprint';
    // hysteresis so pace doesn't flap tick to tick
    const rank = { walk: 0, sprint: 1, sprintJump: 2 } as const;
    if (want !== this.pace) {
      if (rank[want] < rank[this.pace] || this.tick >= this.paceHoldUntil) { this.paceHoldUntil = this.tick + 8; return want; }
      return this.pace;
    }
    return want;
  }

  private hasFood(): boolean {
    const foods = (this.bot.registry as unknown as { foodsByName?: Record<string, unknown> }).foodsByName ?? {};
    return this.bot.inventory.items().some((i) => i.name in foods);
  }

  // ---- execution --------------------------------------------------------------------------

  private onClimbable(): boolean {
    const b = this.bot.blockAt(this.bot.entity.position.floored());
    return !!b && CLIMBABLE.has(b.name);
  }

  /**
   * Ladder segments (path nodes stacked in one column). Decisions score horizontal progress, which
   * a climb doesn't have, so drive them directly like a player: going up, push toward where the
   * climb exits (into the wall the ladder hangs on) and hold jump; going down, stay centred and let
   * go, sliding at ladder speed. Returns false when not on a ladder segment.
   */
  private ladderTick(plan: Plan): boolean {
    const e = this.bot.entity;
    const below = this.bot.blockAt(e.position.offset(0, -0.2, 0).floored());
    const onTop = !!below && CLIMBABLE.has(below.name); // standing on (or just above) a ladder's top
    if (!this.onClimbable() && !onTop) return false;
    // the run of path nodes in the column we're actually in (the cursor runs ahead on vertical
    // segments, so it can't tell how far up or down we still are)
    const path = plan.path;
    const fx = Math.floor(e.position.x), fz = Math.floor(e.position.z);
    let a = -1, b = -1;
    for (let i = Math.max(0, this.cursor - 8); i < Math.min(path.length, this.cursor + 12); i++) {
      if (path[i]!.x === fx && path[i]!.z === fz) { if (a < 0) a = i; b = i; } else if (a >= 0) break;
    }
    if (a < 0) {
      // a replan mid-descent can start the path at the exit beside the ladder: finish sliding
      // down first (walking at the exit from up here pushes into the wall and climbs back up)
      const next = path[Math.max(0, this.cursor + 1)] ?? path[0];
      if (!this.onClimbable() || !next || e.position.y < next.y + 0.35) return false;
      const body = this.liveBody();
      Object.assign(body.control, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
      this.applyBody(body);
      this.applyPitch(-0.6);
      this.decision = null;
      return true;
    }
    const col = path[a]!;
    let up: boolean;
    if (a !== b) up = path[b]!.y > col.y;
    else if (this.onClimbable() && e.position.y > col.y + 0.35) up = false; // a replan from mid-ladder
    else if (this.onClimbable() && e.position.y < col.y - 0.35) up = true;
    // a replan near the top can leave one node in our column at our own level, with the exit
    // above it: still climbing (otherwise we walk into the ladder's wall without jumping)
    else if (this.onClimbable() && (path[b + 1]?.y ?? -Infinity) > e.position.y + 0.5) up = true;
    else return false;
    // finished: at the top we step out over the edge (normal execution), at the bottom we walk out
    if (!up && e.position.y < path[b]!.y + 0.35) return false;
    const exit = path[Math.min(path.length - 1, b + 1)]!;
    const body = this.liveBody();
    let aimX = col.cx, aimZ = col.cz;
    if (up && (exit.x !== col.x || exit.z !== col.z)) { aimX = exit.cx; aimZ = exit.cz; }
    const onRungs = this.onClimbable();
    if (!up && !onRungs && e.onGround && below && CLIMBABLE.has(below.name)) {
      // the ladder's thin top edge can hold us up: lean away from its wall to drop onto the rungs
      const f = (below.getProperties() as { facing?: string }).facing;
      const off: Record<string, [number, number]> = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] };
      const [ox, oz] = off[f ?? ''] ?? [0, 0];
      aimX += ox * 0.3; aimZ += oz * 0.3;
    }
    // going down, keep the view and step with WASD (turning round on a ladder would push us into walls)
    const drive: Drive = { aimX, aimZ, sprint: false, jump: up ? 'hold' : 'never', lookYaw: up ? null : this.cam.angle };
    applyDrive(body, this.cam, drive, this.sim.world, this.bot.food);
    if (up) { body.control.forward = true; body.control.jump = true; }
    // on the rungs going down, pushing into any wall would climb: keep off the walls
    else if (onRungs && Math.hypot(e.position.x - aimX, e.position.z - aimZ) < 0.12) Object.assign(body.control, { forward: false, back: false, left: false, right: false });
    body.control.sneak = false;
    this.applyBody(body);
    this.applyPitch(up ? 0.5 : -0.6); // look up the ladder climbing, down it descending
    this.decision = null;
    return true;
  }

  private executePath(goal: Vec3): void {
    const plan = this.plan!;
    if (this.ladderTick(plan)) return;
    const t0 = performance.now();
    const d = this.decision;
    const me = this.bot.entity.position;
    let needDecision = !d || this.cursor >= d.targetIndex || this.tick - d.madeAtTick >= 6;
    if (d && !needDecision) {
      const k = this.tick - d.madeAtTick;
      const pred = d.predicted[Math.min(k, d.predicted.length - 1)];
      if (pred && pred.distanceTo(me) > 0.45) needDecision = true; // reality diverged from the plan
    }
    if (needDecision) {
      this.decision = this.decide();
      this.stats.decisions++;
      this.stats.decisionMs.push(performance.now() - t0);
      this.stats.simTicks += this.sim.simTicks;
    }
    const dec = this.decision!;
    const body = this.liveBody();
    const e = this.bot.entity;
    const tgt = plan.path[Math.min(plan.path.length - 1, dec.targetIndex)]!;
    if (dec.fallback && !e.onGround && !this.ent.isInWater && Math.hypot(e.position.x - tgt.cx, e.position.z - tgt.cz) < 0.45) {
      // unverified drop: once over the landing block, stop pushing so momentum doesn't carry us past it
      applyCoast(body, this.cam, null);
    } else applyDrive(body, this.cam, dec.drive, this.sim.world, this.bot.food);
    // vanilla stops sprinting on a major horizontal collision (grazing a wall keeps it)
    if (this.ent.isCollidedHorizontally && !body.isInWater && majorCollision(body.yaw, body.control, e.velocity, e.onGround)) body.control.sprint = false;
    this.fallGuard(body, dec);
    this.applyBody(body);
    this.applyPitch(this.travelPitch(plan, goal));
  }

  /**
   * Safety net under every decision: roll the chosen inputs forward and, if that ends in a
   * damaging fall or lava, override with the first safe alternative (let go, then back-pedal).
   * Planned drops are at most 3 blocks, so any predicted damage is a mistake.
   */
  /**
   * Would holding `controls` for `hold` ticks (then following `dec`'s drive, or releasing the keys
   * when there is none) put us in lava, against a hazard or into a fall of more than 3 blocks?
   */
  private danger(controls: Body['control'], hold: number, yaw: number, dec: Decision | null): boolean {
    const b = this.sim.body();
    const cam: Spring = { ...this.cam };
    let peak = b.onGround ? b.pos.y : Math.max(b.pos.y, this.airPeakY);
    for (let t = 0; t < 16; t++) {
      if (t < hold) { Object.assign(b.control, controls); b.yaw = yaw; }
      else if (dec) applyDrive(b, cam, dec.drive, this.sim.world, this.bot.food);
      else applyCoast(b, cam, null);
      if (t >= hold && dec?.fallback) Object.assign(b.control, { forward: false, sprint: false, jump: false });
      this.sim.step(b);
      if (b.isInLava) return true;
      // contact is only urgent soon; later contact is the next decision's job
      if (t < 6 && this.touchesHazard(this.sim.world, b.pos, 0.42)) return true;
      if (b.isInWater) peak = b.pos.y; // water cancels the fall
      else if (!b.onGround) peak = Math.max(peak, b.pos.y);
      else { if (peak - b.pos.y > 3.0) return true; peak = b.pos.y; }
    }
    // still falling at the horizon: judge where the fall ends (a dive into deep water is fine)
    return peak - b.pos.y > 3.0 && b.vel.y < -0.3 && !this.fallEndsSafely(b.pos, peak);
  }

  private fallGuard(body: Body, dec: Decision): void {
    const danger = (controls: Body['control'], hold: number, yaw = body.yaw): boolean => this.danger(controls, hold, yaw, dec);
    if (!danger(body.control, 3)) return;
    const none = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    // first choice: walk to the centre of the path node we're on (the planned, safe spot)
    const here = this.plan?.path[Math.max(0, this.cursor)];
    const me = this.bot.entity.position;
    if (here && Math.hypot(me.x - here.cx, me.z - here.cz) > 0.15) {
      const center = this.sim.body();
      const cam: Spring = { ...this.cam };
      applyDrive(center, cam, { aimX: here.cx, aimZ: here.cz, sprint: false, jump: 'never', lookYaw: null }, this.sim.world, this.bot.food);
      if (!danger(center.control, 16, center.yaw)) {
        Object.assign(body.control, center.control); body.yaw = center.yaw; this.cam.angle = cam.angle; this.cam.vel = cam.vel;
        this.guardTicks++; this.decision = null; this.emit('guard', { chosen: 'recenter' }); return;
      }
    }
    const options = [none, { ...none, back: true }, { ...none, back: true, sneak: true }];
    for (const o of options) {
      if (!danger(o, 16)) { Object.assign(body.control, o); this.guardTicks++; this.decision = null; this.emit('guard', { chosen: o.back ? 'back' : 'release' }); return; }
    }
    this.emit('guard', { chosen: 'none_safe' });
  }

  /** The live bot as a Body view: applyDrive writes controls and yaw into it. */
  private liveBody(): Body {
    const b = this.sim.body();
    return b;
  }

  private applyBody(body: Body): void {
    const c = body.control;
    for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const) this.bot.setControlState(k, c[k]);
    this.bot.entity.yaw = body.yaw;
  }

  private releaseKeys(): void {
    for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const) this.bot.setControlState(k, false);
  }

  private applyPitch(target: number): void {
    springStepLinear(this.pitch, target, 0.3, 10 * DEG, 3 * DEG);
    this.pitch.angle = Math.max(-90 * DEG, Math.min(90 * DEG, this.pitch.angle)); // the vanilla range (a sneak-bridge looks ~85 degrees down)
    this.bot.entity.pitch = this.pitch.angle;
  }

  /** Look a few blocks down the path at chest height: slightly down on flats, down on descents. */
  private travelPitch(plan: Plan, goal: Vec3): number {
    const me = this.bot.entity.position;
    const eyeY = me.y + 1.62;
    const ahead = this.pace === 'walk' ? 4 : 7;
    let idx = this.cursor + 1, acc = 0, px = me.x, pz = me.z;
    while (idx < plan.path.length - 1 && acc < ahead) {
      const n = plan.path[idx]!;
      acc += Math.hypot(n.cx - px, n.cz - pz); px = n.cx; pz = n.cz; idx++;
    }
    const n = plan.path[Math.min(idx, plan.path.length - 1)]!;
    const careful = plan.careful[Math.min(this.cursor + 2, plan.careful.length - 1)];
    const lookY = n.y + (careful ? 0.2 : 1.0);
    const target = pitchTo(n.cx - me.x, lookY - eyeY, n.cz - me.z);
    void goal;
    return Math.max(-50 * DEG, Math.min(25 * DEG, target));
  }

  /**
   * Pick a drive: aim as far ahead along the path as a simulated run safely reaches, using the
   * fastest input style the current pace allows. Falls back to the next node at walking pace.
   */
  private decide(): Decision {
    const plan = this.plan!;
    const path = plan.path;
    const start = performance.now();
    const allowed: Array<{ sprint: boolean; jump: JumpMode }> = [];
    if (this.pace === 'sprintJump') allowed.push({ sprint: true, jump: 'hold' });
    if (this.pace !== 'walk') allowed.push({ sprint: true, jump: 'auto' });
    allowed.push({ sprint: false, jump: 'auto' });
    const lookYaw = this.decoupledLook();

    // Score candidates by progress rate (path distance per tick). Take the farthest lookahead
    // that works, but keep looking at nearer targets while a faster style is still untried there
    // (e.g. a sprint-jump that would overshoot the final node, but not an earlier one).
    let chosen: Decision | null = null;
    let chosenRate = 0;
    let chosenStyleRank = -1;
    const topRank = allowed[0]!.jump === 'hold' ? 2 : allowed[0]!.sprint ? 1 : 0;
    const rankOf = (sprint: boolean, jump: JumpMode) => (jump === 'hold' && sprint ? 2 : sprint ? 1 : 0);
    const ledge = this.ledgeAhead();
    const triedJ = new Set<number>();
    for (const ahead of LOOKAHEADS) {
      const j = Math.min(path.length - 1, ledge, this.cursor + 1 + ahead);
      if (j <= this.cursor || triedJ.has(j)) continue;
      if (ahead > 0 && j === this.cursor + 1) continue; // already covered by smaller lookahead
      triedJ.add(j);
      if (chosen && (chosenStyleRank >= topRank || ahead < 4)) break;
      if (chosen && j === chosen.targetIndex) continue;
      // careful/narrow stretches restrict styles
      let anyCareful = false, anyNarrow = false;
      for (let i = Math.max(0, this.cursor); i <= Math.min(path.length - 1, j + 2); i++) { anyCareful ||= plan.careful[i]!; anyNarrow ||= plan.narrow[i]!; }
      const dist = this.pathDistance(j);
      let foundHere = false;
      for (const style of allowed) {
        if (!style.sprint && foundHere) continue; // walking is never faster than a sprint that worked
        if (chosen && rankOf(style.sprint, style.jump) <= chosenStyleRank) continue; // nearer + same style can't be better
        if (anyCareful && style.jump === 'hold') continue;
        if (anyNarrow && style.sprint) continue;
        const n = path[j]!;
        const drive: Drive = { aimX: n.cx, aimZ: n.cz, sprint: style.sprint, jump: path[j]!.parkour || path[Math.min(j, this.cursor + 1)]!.parkour ? 'hold' : style.jump, lookYaw };
        const res = this.simulate(drive, j, anyCareful || anyNarrow, j === ledge);
        if (this.trace) this.trace.push({ j, ahead, sprint: style.sprint, jump: drive.jump, ticks: res?.ticks ?? null, why: this.lastSimFail });
        if (res) {
          foundHere = true;
          const rate = dist / Math.max(1, res.ticks);
          if (!chosen || rate > chosenRate * 1.03) {
            chosen = { drive, targetIndex: j, predicted: res.predicted, madeAtTick: this.tick };
            chosenRate = rate;
            chosenStyleRank = rankOf(style.sprint, drive.jump);
          }
        }
        if (performance.now() - start > DECISION_BUDGET_MS && chosen) break;
      }
      if (performance.now() - start > DECISION_BUDGET_MS * 2) break;
    }
    if (chosen) {
      if (this.trace) { this.emit('decision', { cursor: this.cursor, chosen: { j: chosen.targetIndex, sprint: chosen.drive.sprint, jump: chosen.drive.jump, rate: +chosenRate.toFixed(3) }, tried: this.trace }); this.trace = []; }
      return chosen;
    }
    // fallback: walk at the next node, jumping only where a step needs it
    this.stats.fallbacks++;
    let n = path[Math.min(path.length - 1, this.cursor + 1)]!;
    const me = this.bot.entity.position;
    // before the first node (cursor -1) the block we stand on is "here"
    const own = this.nodeAt(me);
    const here = path[this.cursor] ?? (this.bot.entity.onGround && this.standable(own) ? own : undefined);
    // the straight line would clip a corner (block or hazard): go via this node's centre, or via
    // a free side cell when the step is diagonal (how a person steps round a cactus)
    if (here && !this.clearLine(me, n)) {
      const side = (x: number, z: number): PathNode => ({ x, y: here.y, z, cx: x + 0.5, cz: z + 0.5, parkour: false });
      const options: PathNode[] = [];
      if (Math.hypot(me.x - here.cx, me.z - here.cz) > 0.2) options.push(here);
      if (n.x !== here.x && n.z !== here.z) options.push(side(n.x, here.z), side(here.x, n.z));
      const pick = options.find((o) => (o === here || this.standable(o)) && this.clearLine(me, o) && (o === here || this.clearLine(new Vec3(o.cx, o.y, o.cz), n)));
      if (pick) n = pick;
    }
    const dropping = n.y < Math.floor(me.y + 0.01);
    return { drive: { aimX: n.cx, aimZ: n.cz, sprint: false, jump: n.parkour ? 'hold' : dropping ? 'never' : 'auto', lookYaw: null }, targetIndex: this.cursor + 1, predicted: [], madeAtTick: this.tick, fallback: true };
  }

  /**
   * First path node ahead that is a ledge: a drop of 2+ leaves it and, counted from the highest
   * point between us and it, missing it would be a damaging fall (a staircase of drops). The
   * lookahead aims no further and lands on it before going on: a sprinting shortcut past it
   * drifts over its edge while still falling (natural hillside: 5-block fall, 2 hp).
   */
  private ledgeAhead(): number {
    const path = this.plan!.path;
    let hi = Math.floor(this.bot.entity.position.y + 0.01);
    for (let i = Math.max(0, this.cursor); i < path.length - 1; i++) {
      const n = path[i]!, next = path[i + 1]!;
      if (i > this.cursor && next.y <= n.y - 2 && hi - next.y > 3) return i;
      hi = Math.max(hi, n.y);
    }
    return Infinity;
  }

  private pathDistance(j: number): number {
    const path = this.plan!.path;
    const p = this.bot.entity.position;
    let len = 0, px = p.x, pz = p.z;
    for (let i = Math.max(0, this.cursor + 1); i <= j; i++) { const n = path[i]!; len += Math.hypot(n.cx - px, n.cz - pz); px = n.cx; pz = n.cz; }
    return len;
  }

  /** Aim point for direct pursuit: where the target will be shortly. */
  private leadPoint(target: Entity): Vec3 {
    const v = this.targetVelocity();
    return new Vec3(target.position.x + v.x * 6, target.position.y, target.position.z + v.z * 6);
  }

  private directDrive(target: Entity, d: number, steer = this.steer, noHop = this.noHop): Drive {
    const lead = this.leadPoint(target);
    const me = this.bot.entity.position;
    const [aimX, aimZ] = steerAim(me.x, me.z, lead.x, lead.z, steer);
    const lookYaw = this.pace === 'walk' && d < 7 && steer === 0 ? yawTo(me.x, me.z, target.position.x, target.position.z) : null;
    return { aimX, aimZ, sprint: this.pace !== 'walk', jump: this.pace === 'sprintJump' && !noHop ? 'hold' : 'auto', lookYaw };
  }

  /**
   * Can we pursue directly? Tries running straight at the target, then weaving at growing
   * angles (like a player stepping round a trunk), and keeps the gentlest heading that stays
   * clear. Path mode is only for when no heading works (walls, gaps, height changes).
   */
  private directClear(target: Entity, d: number): boolean {
    if (Math.abs(target.position.y - this.bot.entity.position.y) > 2.5) { this.steer = 0; this.noHop = false; return false; }
    const prev = this.steer;
    const sign = prev < 0 ? -1 : 1;
    const order = [0, prev];
    for (const a of STEER_FAN) order.push(sign * a, -sign * a);
    // under low leaves a sprint-jump hits its head and hangs in the air: drop the hop first
    const hops = this.pace === 'sprintJump' ? [false, true] : [false];
    let firstFail = '';
    for (const o of new Set(order)) {
      for (const noHop of hops) {
        const r = this.simDirect(target, d, o, noHop);
        if (!firstFail) firstFail = this.lastSimFail;
        if (r && r.collisions === 0) {
          if (this.trace && (o !== prev || noHop !== this.noHop)) this.emit('steer', { deg: Math.round((o * 180) / Math.PI), noHop, straightFail: firstFail });
          this.steer = o; this.noHop = noHop; this.lastSimFail = ''; return true;
        }
      }
    }
    // nothing collision-free: brushing past is still better than stopping to plan
    this.steer = 0; this.noHop = hops.length > 1;
    const r = this.simDirect(target, d, 0, this.noHop);
    this.lastSimFail = firstFail;
    return !!r && r.collisions <= 2;
  }

  /**
   * Simulate direct pursuit with a heading offset for ~0.8 s, chasing where the target is
   * going (a close follower must look past the target's current spot, or it sees trunks too
   * late to steer round them). null = unsafe, or a weave that doesn't close on the target.
   */
  private simDirect(target: Entity, d: number, steer: number, noHop: boolean): { collisions: number } | null {
    const drive = this.directDrive(target, d, steer, noHop);
    this.lastSimFail = '';
    const body = this.sim.body();
    const cam: Spring = { ...this.cam };
    const world = this.sim.world;
    const v = this.targetVelocity();
    // entering water is for reaching someone in it; once we're wet anyway, swimming straight
    // to them (e.g. to the exit) beats a dry detour round the pool
    const targetWet = this.submerged(target.position) || this.ent.isInWater;
    let peak = body.pos.y, collisions = 0, travelled = 0, toward = 0;
    const startY = body.pos.y;
    const HORIZON = 16;
    for (let t = 0; t < HORIZON; t++) {
      const tx = target.position.x + v.x * t, tz = target.position.z + v.z * t;
      const [ax, az] = steerAim(body.pos.x, body.pos.z, tx + v.x * 6, tz + v.z * 6, steer);
      drive.aimX = ax; drive.aimZ = az;
      const px = body.pos.x, pz = body.pos.z;
      applyDrive(body, cam, drive, world, this.bot.food);
      this.sim.step(body);
      const mx = body.pos.x - px, mz = body.pos.z - pz;
      travelled += Math.hypot(mx, mz);
      const rx = tx - px, rz = tz - pz, rl = Math.hypot(rx, rz) || 1;
      toward += (mx * rx + mz * rz) / rl;
      if (body.isInLava || (body.isInWater && !targetWet)) return this.simFail('liquid', t);
      if (body.isInWater) return { collisions }; // in we go: swimming takes over
      if (body.isCollidedHorizontally) { if (++collisions > 2) return this.simFail('collide', t); }
      if (!body.onGround) peak = Math.max(peak, body.pos.y);
      else { if (peak - body.pos.y > 3) return this.simFail('fall', t); peak = body.pos.y; }
      if (body.onGround && body.pos.y < startY - 1.1 && body.pos.y < target.position.y - 1.1) return this.simFail('drop', t); // dropped off something
      if (Math.hypot(body.pos.x - tx, body.pos.z - tz) < 1.5) break;
    }
    // a weave must still mostly head for the target, not just run off somewhere clear
    if (steer !== 0 && toward < 0.4 * travelled) return this.simFail('no_progress', HORIZON);
    return { collisions };
  }

  private directTick(target: Entity, d: number): void {
    const dec: Decision = { drive: this.directDrive(target, d), targetIndex: 0, predicted: [], madeAtTick: this.tick };
    const body = this.liveBody();
    applyDrive(body, this.cam, dec.drive, this.sim.world, this.bot.food);
    const e = this.bot.entity;
    if (this.ent.isCollidedHorizontally && !body.isInWater && majorCollision(body.yaw, body.control, e.velocity, e.onGround)) body.control.sprint = false;
    this.fallGuard(body, dec);
    this.applyBody(body);
    this.applyPitch(d < 8 ? (this.facePitch(target) ?? 0) * 0.6 : -8 * DEG);
  }

  /** Solid floor, two free blocks, nothing that hurts. */
  private standable(n: PathNode): boolean {
    const w = this.sim.world;
    const floor = w.getBlock(new Vec3(n.x, n.y - 1, n.z));
    const feet = w.getBlock(new Vec3(n.x, n.y, n.z));
    const head = w.getBlock(new Vec3(n.x, n.y + 1, n.z));
    return !!floor && floor.boundingBox === 'block' && !CONTACT_HURT.has(floor.name) && floor.name !== 'magma_block'
      && (!feet || (feet.boundingBox !== 'block' && !CONTACT_HURT.has(feet.name))) && (!head || head.boundingBox !== 'block');
  }

  /** Can our hitbox slide straight from `from` to the centre of `n` at feet and head height? */
  private clearLine(from: Vec3, n: PathNode): boolean {
    const world = this.sim.world;
    const dx = n.cx - from.x, dz = n.cz - from.z;
    const len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / 0.25));
    const y0 = Math.floor(from.y + 0.01);
    for (let i = 1; i <= steps; i++) {
      const x = from.x + (dx * i) / steps, z = from.z + (dz * i) / steps;
      for (const [ox, oz] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]] as const) {
        for (const yy of [Math.max(y0, n.y), Math.max(y0, n.y) + 1]) {
          const b = world.getBlock(new Vec3(x + ox, yy + 0.01, z + oz));
          if (b && b.boundingBox === 'block') return false;
        }
      }
      if (this.touchesHazard(world, new Vec3(x, Math.max(y0, n.y), z), 0.42)) return false;
    }
    return true;
  }

  /** Camera yaw for path following (null = look where you go). */
  private decoupledLook(): number | null {
    // Following a path means weaving round things: look where you go. Watching the teammate
    // while walking is for clear, direct pursuit (directDrive). Measured: decoupled look in
    // path mode caused 10+ tick collision stalls among trees.
    return null;
  }

  /** Simulate a drive towards path[j]; returns ticks and trajectory if it gets there safely. */
  private simulate(drive: Drive, j: number, careful: boolean, mustLand = false): { ticks: number; predicted: Vec3[] } | null {
    const plan = this.plan!;
    const path = plan.path;
    const body = this.sim.body();
    const cam: Spring = { ...this.cam };
    const world = this.sim.world;
    const food = this.bot.food;
    const lo = Math.max(0, this.cursor);
    const hi = Math.min(path.length - 1, j + 4); // landing follow-through may carry past j
    let minY = Infinity;
    for (let i = lo; i <= hi; i++) minY = Math.min(minY, path[i]!.y);
    const me = this.bot.entity.position;
    minY = Math.min(minY, Math.floor(me.y + 0.01));
    const corridor = careful ? 0.55 : 1.15;
    const maxTicks = 14 + 6 * (j - this.cursor);
    const target = path[j]!;
    const predicted: Vec3[] = [body.pos.clone()];
    let collisions = 0;
    let reachedAt = -1;
    let peakY = body.onGround ? body.pos.y : Math.max(body.pos.y, this.airPeakY);
    const segDist = (x: number, z: number) => {
      let best = Infinity;
      let ax = me.x, az = me.z;
      for (let i = lo; i <= hi; i++) {
        const n = path[i]!;
        best = Math.min(best, distToSegmentXZ(x, z, ax, az, n.cx, n.cz));
        ax = n.cx; az = n.cz;
      }
      return best;
    };
    const next = path[j + 1];
    this.lastSimFail = '';
    for (let t = 1; t <= maxTicks + 12; t++) {
      if (reachedAt >= 0 && next) applyDrive(body, cam, { ...drive, aimX: next.cx, aimZ: next.cz }, world, food);
      else applyDrive(body, cam, drive, world, food);
      const v0 = { x: body.vel.x, z: body.vel.z }, ground0 = body.onGround;
      this.sim.step(body);
      predicted.push(body.pos.clone());
      if (body.isInLava) return this.simFail('lava', t);
      // a sprint passes hazards wider: at speed reality drifts a few cm a tick from the sim
      // (natural_long: a sprint-jump past a cactus corner with ~0.1 predicted clearance cost 1 hp)
      if (this.touchesHazard(world, body.pos, drive.sprint ? 0.55 : 0.45)) return this.simFail('hazard_contact', t);
      if (!body.onGround && !body.isInWater) peakY = Math.max(peakY, body.pos.y);
      else { if (body.onGround && peakY - body.pos.y > 3.0) return this.simFail('fall_damage', t); peakY = body.pos.y; }
      // a stall against a wall fails; sliding along one (round a corner, down a 1-wide tunnel)
      // doesn't. A sprint fails on a collision that would cancel it in vanilla (a major one:
      // the sim keeps sprinting, reality wouldn't); grazing a wall keeps a sprint.
      if (body.isCollidedHorizontally && !body.isInWater && ((body.control.sprint && majorCollision(body.yaw, body.control, v0, ground0)) || Math.hypot(body.vel.x, body.vel.z) < 0.1)) { collisions++; if (collisions > 1) return this.simFail('collide', t); }
      // falls are judged by landing height (fall_damage) and landing below the path, not speed
      if (body.pos.y < minY - 0.3 && body.onGround) return this.simFail('below', t); // landed below the path
      if (segDist(body.pos.x, body.pos.z) > corridor) return this.simFail('corridor', t);
      if (reachedAt < 0) {
        const fx = Math.floor(body.pos.x), fz = Math.floor(body.pos.z);
        if (fx === target.x && fz === target.z && body.pos.y >= target.y - 0.6 && body.pos.y <= target.y + 1.4 && (!mustLand || body.onGround)) {
          reachedAt = t;
          if (!next && (body.onGround || body.isInWater)) return { ticks: t, predicted };
        } else if (t >= maxTicks) return this.simFail('slow', t);
      } else {
        // follow-through: must land safely on the path within a few ticks
        if ((body.onGround || body.isInWater) && t - reachedAt >= 2) {
          const fy = body.pos.y;
          if (fy < minY - 0.3) return this.simFail('land_below', t);
          return { ticks: reachedAt, predicted };
        }
        if (t - reachedAt > 12) return this.simFail('no_land', t);
      }
    }
    return null;
  }

  /** Would a hitbox at `pos` (slightly inflated) touch a block that hurts on contact? */
  private touchesHazard(world: World, pos: Vec3, r = 0.45): boolean {
    // measured: vanilla cactus damage landed with a 0.1-0.2 block gap, so margins are generous;
    // planning sims use 0.45 (prefer distance), the live guard 0.42 (node centres beside a cactus pass)
    for (const dy of [-0.15, 0.01, 1.0]) for (const [ox, oz] of [[-r, -r], [r, -r], [-r, r], [r, r], [0, 0]] as const) {
      const b = world.getBlock(new Vec3(pos.x + ox, pos.y + dy, pos.z + oz));
      if (b && CONTACT_HURT.has(b.name)) return true;
    }
    const below = world.getBlock(new Vec3(pos.x, pos.y - 0.2, pos.z));
    return !!below && below.name === 'magma_block';
  }

  /** Falling from `peak`, now at `pos`: does the column below end in ground <= 3 blocks under the
   *  peak, or in water deep enough for the speed we'll hit it at (see planner safeDive)? */
  private fallEndsSafely(pos: Vec3, peak: number): boolean {
    const w = this.sim.world;
    const x = Math.floor(pos.x), z = Math.floor(pos.z);
    for (let y = Math.floor(pos.y); y > pos.y - 40; y--) {
      const b = w.getBlock(new Vec3(x, y, z));
      if (!b) return false;
      if (b.name === 'water' || b.name === 'flowing_water') {
        const need = Math.ceil(fallSpeedAfter(peak - (y + 1))) + 1;
        for (let d = 1; d < need; d++) { const u = w.getBlock(new Vec3(x, y - d, z)); if (!u || (u.name !== 'water' && u.name !== 'flowing_water')) return false; }
        return true;
      }
      if (b.boundingBox === 'block') return peak - (y + 1) <= 3.0;
    }
    return false;
  }

  private simFail(why: string, t: number): null { this.lastSimFail = `${why}@${t}`; return null; }

  /** Near the end of a plan: brake so we stop on the spot instead of sliding past. */
  private finalApproach(goal: Vec3): void {
    const it = this.intent!;
    const me = this.bot.entity.position;
    // no path to the goal: the plan ends at the closest spot (often an edge: a gap, a cliff, with the
    // goal beyond it). Stop there; don't run on at the goal
    const end = this.plan?.status === 'noPath' ? this.plan.path.at(-1) : null;
    const target = end ? new Vec3(end.cx, end.y, end.cz) : it.entity ? it.entity.position : goal;
    const d = Math.hypot(target.x - me.x, target.z - me.z);
    let body = this.sim.body();
    const lookYaw = it.face && d < 6 ? yawTo(me.x, me.z, it.face.position.x, it.face.position.z) : null;
    // would coasting from here stop within range?
    const coast = this.sim.body();
    const cam: Spring = { ...this.cam };
    for (let t = 0; t < 12; t++) { applyCoast(coast, cam, null); this.sim.step(coast); }
    const coastD = Math.hypot(target.x - coast.pos.x, target.z - coast.pos.z);
    this.pushTicks = this.ent.isCollidedHorizontally ? this.pushTicks + 1 : 0;
    if (this.pushTicks > 20 && it.kind === 'goto') return this.fail(this.plan?.status === 'success' ? 'blocked' : 'unreachable');
    if (coastD <= it.range && this.bot.entity.onGround) {
      applyCoast(body, this.cam, lookYaw);
    } else {
      applyDrive(body, this.cam, { aimX: target.x, aimZ: target.z, sprint: d > 4, jump: 'auto', lookYaw: d < 3.5 ? lookYaw : null }, this.sim.world, this.bot.food);
      // the fall guard's check: never off a drop of more than 3 blocks, lava or a hazard on the way in
      if (this.danger(body.control, 3, body.yaw, null)) { body = this.sim.body(); applyCoast(body, this.cam, lookYaw); this.guardTicks++; this.emit('guard', { chosen: 'final_brake' }); }
    }
    this.applyBody(body);
    this.applyPitch(this.facePitch(it.face) ?? 0);
  }

  private arrive(): void {
    const it = this.intent!;
    const face = it.face;
    this.intent = null;
    this.plan = null;
    this.decision = null;
    this.planner.cancel();
    this.state = 'arrived';
    this.releaseKeys();
    if (face) this.attention = face;
    this.emit('arrived');
  }

  /** Waiting for the first plan: start moving towards the goal if the way is obviously clear. */
  private waitingTick(goal: Vec3): void {
    const body = this.sim.body();
    const me = this.bot.entity.position;
    const yaw = yawTo(me.x, me.z, goal.x, goal.z);
    // Turn towards the goal while thinking, like a person orienting; don't walk blind.
    applyCoast(body, this.cam, yaw);
    this.applyBody(body);
    this.applyPitch(0);
  }

  // ---- swimming -------------------------------------------------------------------------

  /** Chest under water: someone (or a goal) we have to swim to, not walk to. */
  private submerged(p: Vec3): boolean { return isWaterAt(this.sim.world as never, p as never, 0.5); }

  /** `at` is where the target actually is (not the lead point, which may be over a roof or shore). */
  private swimWanted(at: Vec3): boolean {
    if (!this.ent.isInWater) return false;
    const me = this.bot.entity.position;
    const eyeUnder = isWaterAt(this.sim.world as never, me as never, STAND_EYE);
    // stay in swim mode while under water (even if they climbed out) until we're back at the top
    return this.submerged(at) || (this.swim.active && eyeUnder);
  }

  private swimTick(goal: Vec3): void {
    const it = this.intent!;
    const me = this.bot.entity.position;
    const w = this.sim.world;
    const sw = this.swim;
    if (!sw.active) { sw.active = true; sw.yawOff = 0; sw.pitchOff = 0; this.plan = null; this.decision = null; this.planner.cancel(); this.replanReason = null; this.emit('swim', { active: true }); }
    const tgt = it.entity?.position ?? goal;
    const v = it.entity ? this.targetVelocity() : new Vec3(0, 0, 0);
    const d3 = Math.hypot(tgt.x - me.x, tgt.y - me.y, tgt.z - me.z);
    if (d3 <= it.range) {
      if (it.kind !== 'follow') return this.arrive();
      // close enough: hover, watching them; tap jump so we don't sink below them; water keeps
      // momentum, so back off if we're drifting into their space
      const body = this.liveBody();
      applySwim(body, this.cam, this.pitch, { aimX: tgt.x, aimY: tgt.y + 1.2, aimZ: tgt.z, forward: false, sprint: false, jump: me.y < tgt.y - 0.6 }, w, this.bot.food);
      if (d3 < it.range - 1.2) body.control.back = true;
      this.applyBody(body); this.bot.entity.pitch = this.pitch.angle;
      return;
    }
    // pace: sprint-swim to close a real gap, ease off as we near the follow distance (a sprint
    // glides ~2 blocks after letting go)
    const closing = (me.x - tgt.x) * (v.x) + (me.z - tgt.z) * (v.z) > 0 ? 0 : Math.hypot(v.x, v.z);
    const glide = 2.2 - closing * 6;
    const aim = new Vec3(tgt.x + v.x * 6, tgt.y + 0.3, tgt.z + v.z * 6);
    const drive: SwimDrive = { aimX: aim.x, aimY: aim.y, aimZ: aim.z, forward: true, sprint: d3 > it.range + Math.max(0.8, glide), jump: aim.y > me.y + 1.5 };
    if (this.tick % 2 === 0) this.chooseSwimOffsets(drive, aim);
    const body = this.liveBody();
    applySwim(body, this.cam, this.pitch, this.offsetSwim(drive, me, sw.yawOff, sw.pitchOff), w, this.bot.food);
    this.applyBody(body); this.bot.entity.pitch = this.pitch.angle;
  }

  /**
   * Lava reflex: in lava, get out onto the nearest dry ground (the bank it fell or was flowed in
   * from), jumping up it, whatever the task. Locomotion never walks into lava, but lava a dig let
   * out, or a fall, can put us in it; with nothing pulling us out, 20 hp went in ~2 s (A8 mission 8,
   * seed 15 died so three times on day 1). Returns true when it has taken the controls this tick.
   */
  private lavaTick(): boolean {
    const e = this.bot.entity as Entity & { isInLava?: boolean };
    const me = e.position, f = me.floored();
    const lavaAt = (p: Vec3) => this.bot.blockAt(p)?.name === 'lava';
    // bobbing up out of the surface isn't out: until it stands on dry ground (or 5 s), keep going
    const dry = !e.isInLava && !lavaAt(f) && !lavaAt(f.offset(0, -1, 0));
    if (!e.isInLava && (!this.inLava || dry || this.tick - this.lavaSince > 100)) {
      if (dry) this.lastDry = me.clone();
      if (this.inLava) { this.inLava = false; this.plan = null; this.decision = null; this.direct = null; this.emit('lava', { mode: 'out', ticks: this.tick - this.lavaSince }); }
      return false;
    }
    const open = (p: Vec3) => { const b = this.bot.blockAt(p); return Boolean(b) && b!.boundingBox === 'empty' && !/^(lava|fire|soul_fire)$/.test(b!.name); };
    const ground = (p: Vec3) => { const b = this.bot.blockAt(p); return Boolean(b) && b!.boundingBox === 'block' && !/^(magma_block|campfire|soul_campfire)$/.test(b!.name); };
    let exit: Vec3 | null = null, best = Infinity;
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dz) continue;
      const c = f.offset(dx, dy, dz);
      if (!ground(c.offset(0, -1, 0)) || !open(c) || !open(c.offset(0, 1, 0))) continue;
      const cost = Math.hypot(dx, dz) + Math.max(0, dy) * 0.5;
      if (cost < best) { best = cost; exit = c.offset(0.5, 0, 0.5); }
    }
    const to = exit ?? this.lastDry;
    if (!this.inLava) { this.inLava = true; this.lavaSince = this.tick; this.emit('lava', { mode: 'escape', to: to?.toArray().map((n) => +n.toFixed(1)) ?? null }); }
    const body = this.liveBody();
    if (to) {
      const heading = yawTo(me.x, me.z, to.x, to.z);
      applyCoast(body, this.cam, heading);
      Object.assign(body.control, keysFor(heading, this.cam.angle));
    } else applyCoast(body, this.cam, null);
    body.control.jump = true; // swim up out of it and up the bank
    springStepLinear(this.pitch, 0, 0.3, 10 * DEG, 3 * DEG);
    this.applyBody(body); this.bot.entity.pitch = this.pitch.angle;
    return true;
  }

  /** Breath reflex. Returns true when it has taken the controls this tick. */
  private breathTick(): boolean {
    const e = this.bot.entity;
    const wet = this.ent.isInWater;
    if (!wet && this.breathMode === 'free' && (this.bot.oxygenLevel ?? 20) >= 20) return false;
    const reg = this.bot.registry as unknown as { effects?: Record<number, { name: string }> };
    const effects = Object.keys((e as unknown as { effects?: Record<string, unknown> }).effects ?? {}).map((id) => reg.effects?.[Number(id)]?.name ?? '').filter(Boolean);
    const helmet = this.bot.inventory?.slots?.[5] as unknown as { enchants?: Array<{ name: string; lvl: number }> } | null;
    const respiration = helmet?.enchants?.find((x) => x.name === 'respiration')?.lvl ?? 0;
    this.breathWorld ??= stateWorld(this.bot);
    const tgt = this.intent?.entity?.position ?? this.intent?.target;
    const stayingUnder = !this.intent || (!!tgt && this.submerged(tgt)); // idle under water: assume we stay
    const st = this.breath.decide({ pos: e.position, oxygen: this.bot.oxygenLevel ?? 20, effects, respiration, world: this.breathWorld, stayingUnder }, this.tick);
    if (st.mode !== this.breathMode) {
      this.emit('breath', { mode: st.mode, oxygen: st.oxygen, ticksLeft: st.ticksLeft, target: st.target ? { kind: st.target.kind, distance: st.target.distance, at: st.target.stand.toArray().map((n) => +n.toFixed(1)) } : null });
      if (st.mode === 'free') { this.plan = null; this.decision = null; this.direct = null; } // resume the task fresh
      this.breathMode = st.mode;
    }
    if (st.mode === 'free') return false;
    const me = e.position;
    const w = this.sim.world;
    const body = this.liveBody();
    const t = st.target;
    if (st.mode === 'refilling') {
      // hold the breathable spot: head pressed up into the pocket / treading at the surface
      const watch = this.intent?.entity?.position;
      if (t && t.kind !== 'surface') {
        // stay centred in the pocket / door / column, glancing at a teammate if there is one
        const hd = Math.hypot(t.stand.x - me.x, t.stand.z - me.z);
        applyCoast(body, this.cam, watch ? yawTo(me.x, me.z, watch.x, watch.z) : null);
        if (hd > 0.12) Object.assign(body.control, keysFor(yawTo(me.x, me.z, t.stand.x, t.stand.z), this.cam.angle));
        body.control.jump = t.kind !== 'bubble_column';
        springStepLinear(this.pitch, 0, 0.3, 10 * DEG, 3 * DEG);
      } else {
        // treading water at the top, watching them
        const look = watch ?? me.offset(Math.sin(-this.cam.angle), 0, -Math.cos(this.cam.angle));
        applySwim(body, this.cam, this.pitch, { aimX: look.x, aimY: me.y + 1.5, aimZ: look.z, forward: false, sprint: false, jump: true }, w, this.bot.food);
      }
    } else {
      // going for air along the flood-fill route (round roofs and walls), sprint-swimming
      let aim = new Vec3(me.x, me.y + 4, me.z);
      if (t) {
        const r = t.route;
        let near = 0, best = Infinity;
        for (let i = 0; i < r.length; i++) { const dd = r[i]!.distanceTo(me); if (dd < best) { best = dd; near = i; } }
        aim = r[Math.min(r.length - 1, near + 3)]!.offset(0, 0.3, 0);
        const hd = Math.hypot(t.stand.x - me.x, t.stand.z - me.z);
        if (hd < 1.6 && t.stand.y - me.y < 2.5 && me.y < t.stand.y + 0.5) {
          // last stretch: stop sprinting, line up under it (a pocket can be 1 wide, we're 0.6),
          // then float straight up with jump held, nudging with whichever keys fix the offset.
          // Not from above it: a pocket off the side below us (a tunnel into a roofed aquifer) is
          // reached by following the route down, and floating up pins us under the roof (A8 seed 1 drowned so)
          const heading = yawTo(me.x, me.z, t.stand.x, t.stand.z);
          applyCoast(body, this.cam, null);
          if (hd > 0.12) Object.assign(body.control, keysFor(heading, this.cam.angle));
          body.control.jump = true;
          springStepLinear(this.pitch, 0, 0.3, 10 * DEG, 3 * DEG);
          this.applyBody(body); this.bot.entity.pitch = this.pitch.angle;
          return true;
        }
      }
      applySwim(body, this.cam, this.pitch, { aimX: aim.x, aimY: aim.y, aimZ: aim.z, forward: true, sprint: true, jump: aim.y > me.y + 0.5 }, w, this.bot.food);
    }
    this.applyBody(body); this.bot.entity.pitch = this.pitch.angle;
    return true;
  }

  /** Rotate the aim about us: yaw offset round the vertical, pitch offset up/down. */
  private offsetSwim(d: SwimDrive, from: Vec3, yawOff: number, pitchOff: number): SwimDrive {
    if (yawOff === 0 && pitchOff === 0) return d;
    const dx = d.aimX - from.x, dy = d.aimY - from.y, dz = d.aimZ - from.z;
    const h = Math.hypot(dx, dz) || 1e-6;
    const L = Math.min(Math.hypot(h, dy), 5);
    const yaw = Math.atan2(dz, dx) + yawOff;
    const pitch = Math.max(-80 * DEG, Math.min(80 * DEG, Math.atan2(dy, h) + pitchOff));
    return { ...d, aimX: from.x + Math.cos(yaw) * Math.cos(pitch) * L, aimY: from.y + Math.sin(pitch) * L, aimZ: from.z + Math.sin(yaw) * Math.cos(pitch) * L };
  }

  /** Like directClear for swimming: keep the gentlest heading that stays clear of walls and lava. */
  private chooseSwimOffsets(drive: SwimDrive, aim: Vec3): void {
    const sw = this.swim;
    const order: Array<[number, number]> = [[0, 0], [sw.yawOff, sw.pitchOff]];
    for (const a of [20, 40, 60].map((x) => x * DEG)) for (const p of [0, 30 * DEG, -30 * DEG]) { order.push([a, p], [-a, p]); }
    order.splice(2, 0, [0, 30 * DEG], [0, -30 * DEG]);
    const seen = new Set<string>();
    for (const [yo, po] of order) {
      const key = `${yo.toFixed(3)},${po.toFixed(3)}`;
      if (seen.has(key)) continue; seen.add(key);
      if (this.simSwim(drive, aim, yo, po)) {
        if (this.trace && (yo !== sw.yawOff || po !== sw.pitchOff)) this.emit('swim_steer', { yaw: Math.round(yo / DEG), pitch: Math.round(po / DEG) });
        sw.yawOff = yo; sw.pitchOff = po; return;
      }
    }
    sw.yawOff = 0; sw.pitchOff = 0; // nothing clear: push on (the climb-out impulse handles ledges)
  }

  private simSwim(drive: SwimDrive, aim: Vec3, yawOff: number, pitchOff: number): boolean {
    const body = this.sim.body();
    const cam: Spring = { ...this.cam }, pitch: Spring = { ...this.pitch };
    const w = this.sim.world;
    let collisions = 0, travelled = 0, toward = 0;
    for (let t = 0; t < 16; t++) {
      const px = body.pos.x, py = body.pos.y, pz = body.pos.z;
      applySwim(body, cam, pitch, this.offsetSwim(drive, body.pos, yawOff, pitchOff), w, this.bot.food);
      this.sim.step(body);
      if (body.isInLava || this.touchesHazard(w, body.pos)) return false;
      if (body.isCollidedHorizontally && ++collisions > 1) return false;
      const mx = body.pos.x - px, my = body.pos.y - py, mz = body.pos.z - pz;
      travelled += Math.hypot(mx, my, mz);
      const rx = aim.x - px, ry = aim.y - py, rz = aim.z - pz, rl = Math.hypot(rx, ry, rz) || 1;
      toward += (mx * rx + my * ry + mz * rz) / rl;
      if (rl < 1) break;
    }
    return yawOff === 0 && pitchOff === 0 ? true : toward >= 0.4 * travelled;
  }

  private holdTick(target: Entity, d: number): void {
    const body = this.sim.body();
    const me = this.bot.entity.position;
    const yaw = yawTo(me.x, me.z, target.position.x, target.position.z);
    if (d < (this.intent?.backoff ?? 1.4)) {
      // they walked into our space: step back while keeping them in view
      const away = yawTo(target.position.x, target.position.z, me.x, me.z);
      applyDrive(body, this.cam, { aimX: me.x - Math.sin(away) * 2, aimZ: me.z - Math.cos(away) * 2, sprint: false, jump: 'never', lookYaw: yaw }, this.sim.world, this.bot.food);
    } else {
      applyCoast(body, this.cam, yaw);
    }
    this.applyBody(body);
    this.applyPitch(this.facePitch(target) ?? 0);
  }

  private idleLook(): void {
    const lp = this.lookPoint;
    if (lp) {
      const me = this.bot.entity.position;
      const body = this.sim.body();
      applyCoast(body, this.cam, yawTo(me.x, me.z, lp.x, lp.z));
      this.bot.entity.yaw = body.yaw;
      this.applyPitch(pitchTo(lp.x - me.x, lp.y - (me.y + STAND_EYE), lp.z - me.z));
      return;
    }
    const a = this.attention;
    if (!a || !this.bot.entities[a.id]) return;
    const me = this.bot.entity.position;
    if (a.position.distanceTo(me) > 16) return;
    const body = this.sim.body();
    applyCoast(body, this.cam, yawTo(me.x, me.z, a.position.x, a.position.z));
    this.bot.entity.yaw = body.yaw;
    this.applyPitch(this.facePitch(a) ?? 0);
  }

  private facePitch(e: Entity | null): number | null {
    if (!e) return null;
    const me = this.bot.entity.position;
    const eye = me.y + 1.62;
    const h = (e as unknown as { height?: number }).height ?? 1.8;
    return pitchTo(e.position.x - me.x, e.position.y + h * 0.9 - eye, e.position.z - me.z);
  }

  private checkStuck(): void {
    const remaining = this.remainingLength(this.cursor + 1);
    const gd = this.intent ? this.goalPoint().distanceTo(this.bot.entity.position) : 0;
    if (gd < this.bestStuckGoalDist - 2) { this.bestStuckGoalDist = gd; this.stuckReplans = 0; }
    if (remaining < this.bestRemaining - 0.3) { this.bestRemaining = remaining; this.lastProgressTick = this.tick; this.stuckLevel = 0; return; }
    const stalled = this.tick - this.lastProgressTick;
    if (stalled > 30 && this.stuckLevel === 0) {
      this.stuckLevel = 1; this.stats.stuckRecoveries++;
      this.decision = null; // re-decide; fallback walks straight at next node with step jumps
      this.emit('stuck', { level: 1 });
    } else if (stalled > 60 && this.stuckLevel === 1) {
      this.stuckLevel = 2; this.stats.stuckRecoveries++;
      this.emit('stuck', { level: 2 });
      // replanning resets the progress clock, so count replans that didn't help
      if (++this.stuckReplans >= 3) return this.fail('stuck');
      // the step we couldn't make (a diagonal jump up a cramped spiral, say) is likely to beat us
      // again: plan around it rather than straight back into it
      const next = this.plan?.path[this.cursor + 1];
      if (next) { this.planner.avoid(next.x, next.y, next.z); this.emit('avoid', { at: [next.x, next.y, next.z] }); }
      this.requestReplan('stuck');
    } else if (stalled > 140) {
      this.fail('stuck');
    }
  }
}

export function wrapYawDeg(a: number) { return wrap(a) / DEG; }
