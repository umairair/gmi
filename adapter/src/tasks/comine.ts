/**
 * Mining alongside a player ("let's mine", A7): the way two players branch-mine together. We dig
 * our own 1x2 tunnel parallel to theirs, `LANE` blocks to one side (two blocks of rock between, the
 * usual branch spacing), level with them, keeping roughly abreast of them (at most `LEAD` cells
 * ahead), and take the ore our walls show. Their tunnel is theirs: we never break a block within one
 * block of their line (|lateral| <= 1) ahead of where they stand, and we only stand in it behind
 * them, to get into our own. No pickaxe: we make one first (`GatherSkill`).
 *
 * Their line is read from what we see of them: where they stand, the way they face, and which way
 * the rock is. When they leave it (turn a corner, go up or down), we read it again. Everything else
 * comes from the world each step (the first cell of our lane that isn't open yet is the next to dig),
 * so resuming after a fight is just starting again: walk back into our lane and carry on.
 * Maintained: it runs until stopped or superseded.
 */
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import type { Channel, Skill, SkillCtl } from './arbiter.ts';
import { aimAt, eyeOf, walkTo, type WorkMover } from '../act/body.ts';
import { acquirerFor, digOpen, equipFor, fluidBeside, GatherSkill, inventory, sealCells, type WorkLog } from './gather.ts';
import { builtReason } from '../act/built.ts';

export const LANE = 3;
/** cells we may be ahead of them along their line */
const LEAD = 2;
/** further than this from them (along our lanes) or off their level: go back to them */
const FAR = 24;
/** they are this far off the line they were digging: read it again */
const OFF_LINE = 2;
const REACH = 4.3;
const WAIT_TICKS = 10;
const MAX_FAILS = 5;
const ORES_PER_CELL = 8;

type Dir = [number, number];
const DIRS: Dir[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Their line: through the centre of block `o` (their feet when we read it) heading `dir`; our lane is on its `side` (+1/-1). */
export interface Lane { o: Vec3; dir: Dir; side: 1 | -1 }
/** how far along their line a point is (a block's centre: a whole number) */
export const alongOf = (l: Lane, p: { x: number; z: number }) => (p.x - l.o.x - 0.5) * l.dir[0] + (p.z - l.o.z - 0.5) * l.dir[1];
/** how far to the side of it (positive: the [-dz, dx] side; a block's centre: a whole number) */
export const latOf = (l: Lane, p: { x: number; z: number }) => -(p.x - l.o.x - 0.5) * l.dir[1] + (p.z - l.o.z - 0.5) * l.dir[0];
/** the block `k` along their line, `lat` to its side, `dy` above their floor */
export const cellAt = (l: Lane, k: number, lat: number, dy = 0) => new Vec3(l.o.x + l.dir[0] * k - l.dir[1] * lat, l.o.y + dy, l.o.z + l.dir[1] * k + l.dir[0] * lat);
/**
 * May we break block `p`? Never in or beside their tunnel (|lateral| <= 1), except, with `behind`,
 * behind where they stand (`pa`: their cell along it), to dig across into our own lane.
 */
export const mayDig = (l: Lane, p: Vec3, pa: number, behind = false) => Math.abs(latOf(l, center(p))) >= 2 || (behind && alongOf(l, center(p)) < pa - 1);

export class CoMineSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  private token: SkillCtl['token'] | null = null;
  private lane: Lane | null = null;
  private switched = false;
  private inner: GatherSkill | null = null;
  /** where they were a few seconds ago (which way they are going) */
  private trail: Array<{ t: number; p: Vec3 }> = [];

  constructor(private bot: Bot, private loco: WorkMover, private player: string, private onWork?: (w: WorkLog) => void) {}

  start(ctl: SkillCtl): void {
    this.token = ctl.token;
    void this.run(ctl).catch((err) => {
      if (err instanceof Cancelled || ctl.token.cancelled) return;
      ctl.fail(`mine_with: ${(err as Error).message}`);
    });
  }
  suspend(): void {
    this.token = null;
    this.inner?.suspend();
    this.inner = null;
    if (this.bot.targetDigBlock) try { this.bot.stopDigging(); } catch { /* not digging */ }
    this.loco.lookAt?.(null);
    this.loco.stop();
  }
  cancel(): void { this.suspend(); }

  /** the line we are mining beside (scenario logs) */
  get current(): Readonly<Lane> | null { return this.lane; }

  private check(ctl: SkillCtl): void { if (ctl.token.cancelled || this.token !== ctl.token) throw new Cancelled(); }

  private async run(ctl: SkillCtl): Promise<void> {
    let fails = 0, unseen = 0;
    for (;;) {
      this.check(ctl);
      const them = this.bot.players[this.player]?.entity;
      if (!them) {
        if (++unseen > 10) { ctl.fail('target_lost'); return; }
        await this.idle(ctl);
        continue;
      }
      unseen = 0;
      this.note(them);
      if (!this.hasPickaxe()) {
        const why = await this.getPickaxe(ctl);
        if (why) { ctl.fail(`no_pickaxe:${why}`); return; }
        continue;
      }
      const r = await this.unit(ctl, them);
      if (r === 'wait') { fails = 0; await this.idle(ctl); continue; }
      if (r === 'ok') { fails = 0; continue; }
      if (r.startsWith('blocked') && !this.switched && this.lane) {
        // our side can't go on (water, a drop, someone's build): the other side of them
        this.switched = true;
        this.lane = { ...this.lane, side: this.lane.side === 1 ? -1 : 1 };
        this.onWork?.({ kind: 'explore', from: [this.lane.o.x, this.lane.o.y, this.lane.o.z], dir: this.lane.dir, dug: 0, found: false, stop: `comine_switch:${r}` });
        continue;
      }
      if (r.startsWith('blocked') || ++fails >= MAX_FAILS) { ctl.fail(r.startsWith('blocked') ? `lane_${r}` : 'no_progress'); return; }
      await this.idle(ctl);
    }
  }

  /** One unit of work: get to our lane, dig its next cell (and the ore it shows), or wait for them. */
  private async unit(ctl: SkillCtl, them: Entity): Promise<'ok' | 'wait' | 'stuck' | `blocked:${string}`> {
    const lane = this.laneFor(them);
    const me = this.bot.entity.position;
    const pa = Math.round(alongOf(lane, them.position));
    const lat = lane.side * LANE;
    // far from them, or not on their level: go back to them first
    if (me.distanceTo(them.position) > FAR || Math.abs(Math.floor(me.y + 0.2) - lane.o.y) > 2) {
      return (await this.walk(ctl, them.position, 3, 400)) ? 'ok' : 'stuck';
    }
    const myLat = latOf(lane, me), ka = Math.round(alongOf(lane, me));
    const inLane = Math.abs(myLat - lat) < 0.8;
    // the first cell of our lane, from where we are, that isn't open: the next to dig
    const from = Math.min(ka, pa);
    let k = from;
    while (k <= pa + LEAD && this.open(cellAt(lane, k, lat))) k++;
    if (!inLane && !this.standable(cellAt(lane, k - 1, lat))) {
      // our lane is rock here (we are in their tunnel, or beside it): dig across to it, behind them
      if (ka > pa - 2) return (await this.walk(ctl, center(cellAt(lane, pa - 2, Math.round(myLat))), 0.45, 300)) ? 'ok' : 'stuck';
      return this.cross(ctl, lane, ka, myLat, pa);
    }
    if (k > pa + LEAD) {
      // caught up: wait abreast of them in our lane
      const at = cellAt(lane, Math.min(k - 1, pa + 1), lat);
      if (center(at).distanceTo(me) > 1.2 && this.standable(at)) return (await this.walk(ctl, center(at), 0.45, 300)) ? 'wait' : 'stuck';
      return 'wait';
    }
    const stand = cellAt(lane, k - 1, lat), feet = cellAt(lane, k, lat), head = feet.offset(0, 1, 0);
    if (center(stand).distanceTo(me) > 0.8 && !(await this.walk(ctl, center(stand), 0.45, 400))) return 'stuck';
    if (!this.solid(feet.offset(0, -1, 0))) return 'blocked:drop';
    for (const c of [head, feet]) {
      if (!mayDig(lane, c, pa)) return 'wait';
      const r = await digOpen(this.bot, c, (p) => this.aim(ctl, p), this.onWork, () => this.check(ctl));
      if (r === 'blocked') return `blocked:${this.bot.blockAt(c)?.name ?? 'unloaded'}`;
    }
    if ([head, feet].some((c) => fluidBeside(this.bot, c))) {
      await sealCells(this.bot, [head, feet], (p) => this.aim(ctl, p), this.onWork, () => this.check(ctl));
      return 'blocked:fluid';
    }
    if (!(await this.walk(ctl, center(feet), 0.45, 200))) return 'stuck';
    await this.ores(ctl, lane, [feet, head], pa);
    return 'ok';
  }

  /** Dig sideways from where we stand (`ka` along their line, `myLat` to its side) over to our lane. */
  private async cross(ctl: SkillCtl, lane: Lane, ka: number, myLat: number, pa: number): Promise<'ok' | 'stuck' | `blocked:${string}`> {
    const lat = lane.side * LANE, step = Math.sign(lat - myLat) || lane.side;
    for (let l = Math.round(myLat) + step; step > 0 ? l <= lat : l >= lat; l += step) {
      const feet = cellAt(lane, ka, l), head = feet.offset(0, 1, 0);
      for (const c of [head, feet]) {
        if (!mayDig(lane, c, pa, true)) return 'stuck';
        const r = await digOpen(this.bot, c, (p) => this.aim(ctl, p), this.onWork, () => this.check(ctl));
        if (r === 'blocked') return `blocked:${this.bot.blockAt(c)?.name ?? 'unloaded'}`;
      }
      if (!this.solid(feet.offset(0, -1, 0))) return 'blocked:drop';
      if (!(await this.walk(ctl, center(feet), 0.45, 200))) return 'stuck';
    }
    return 'ok';
  }

  /** Mine ore our tunnel shows (walls and ceiling, not the floor), and the rest of its vein in reach. */
  private async ores(ctl: SkillCtl, lane: Lane, cells: Vec3[], pa: number): Promise<void> {
    const acq = acquirerFor(this.bot);
    const queue = cells.flatMap((c) => NEIGHBOURS.map(([dx, dy, dz]) => c.offset(dx, dy, dz)));
    const tried = new Set<string>();
    for (let n = 0; n < ORES_PER_CELL && queue.length;) {
      const p = queue.shift()!;
      if (tried.has(p.toString())) continue;
      tried.add(p.toString());
      const b = this.bot.blockAt(p);
      if (!b?.name.endsWith('_ore') || p.y < lane.o.y || !mayDig(lane, p, pa)) continue;
      if (p.offset(0.5, 0.5, 0.5).distanceTo(eyeOf(this.bot)) > REACH) continue;
      const tools = acq.toolsFor(b.name);
      if (tools.length && !tools.some((t) => (inventory(this.bot)[t] ?? 0) > 0)) continue; // it would drop nothing
      if (builtReason(this.bot, p)) continue; // ore set into someone's build (beside their torch) is theirs
      await equipFor(this.bot, b);
      await this.aim(ctl, p.offset(0.5, 0.5, 0.5));
      if (this.bot.blockAt(p)?.stateId !== b.stateId || builtReason(this.bot, p)) continue;
      n++;
      const t0 = Date.now();
      await this.bot.dig(b, 'ignore');
      this.check(ctl);
      this.onWork?.({ kind: 'mined', block: b.name, pos: [p.x, p.y, p.z], tool: this.bot.heldItem?.name ?? null, ms: Date.now() - t0 });
      queue.push(...NEIGHBOURS.map(([dx, dy, dz]) => p.offset(dx, dy, dz)));
    }
  }

  /**
   * Their line: kept while they stay on it; read again (where they stand, the way they face or have
   * been going, which way the rock is) when they leave it. Our side: the one we are on.
   */
  private laneFor(them: Entity): Lane {
    const pc = new Vec3(Math.floor(them.position.x), Math.floor(them.position.y + 0.2), Math.floor(them.position.z));
    const l = this.lane;
    if (l && Math.abs(latOf(l, them.position)) < OFF_LINE && Math.abs(pc.y - l.o.y) < 2) return l;
    const yaw = them.yaw, moved = this.trail[0] ? them.position.minus(this.trail[0].p) : new Vec3(0, 0, 0);
    const score = ([dx, dz]: Dir) => {
      const rock = [0, 1].filter((dy) => this.solid(pc.offset(dx, dy, dz))).length; // the face they are digging into
      const facing = -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
      const going = Math.hypot(moved.x, moved.z) >= 2 ? (moved.x * dx + moved.z * dz) / Math.hypot(moved.x, moved.z) : 0;
      return rock + facing + going;
    };
    const dir = [...DIRS].sort((a, b) => score(b) - score(a))[0]!;
    const fresh: Lane = { o: pc, dir, side: 1 };
    fresh.side = latOf(fresh, this.bot.entity.position) < 0 ? -1 : 1;
    this.lane = fresh;
    this.switched = false;
    this.onWork?.({ kind: 'explore', from: [pc.x, pc.y, pc.z], dir, dug: 0, found: false, stop: `comine_lane:${fresh.side}` });
    return fresh;
  }

  private note(them: Entity): void {
    const t = Date.now();
    this.trail.push({ t, p: them.position.clone() });
    while (this.trail.length > 1 && t - this.trail[0]!.t > 5000) this.trail.shift();
  }

  private hasPickaxe(): boolean { return this.bot.inventory.items().some((i) => i.name.endsWith('_pickaxe')); }

  /** Make a pickaxe: stone if what we carry and see makes one without mining, else wood. null: we have one. */
  private async getPickaxe(ctl: SkillCtl): Promise<string | null> {
    const acq = acquirerFor(this.bot);
    const inv = inventory(this.bot);
    const world = { nearest: () => null, tableNear: false, furnaceNear: false } as unknown as Parameters<typeof acq.plan>[3];
    const stone = acq.plan('stone_pickaxe', 1, inv, world);
    const item = stone.ok && stone.steps.every((s) => s.kind !== 'mine') ? 'stone_pickaxe' : 'wooden_pickaxe';
    const g = new GatherSkill(this.bot, this.loco, item, 1, this.onWork);
    this.inner = g;
    const why = await new Promise<string | null>((resolve) => g.start({ token: ctl.token, done: () => resolve(null), fail: (r) => resolve(r) }));
    this.inner = null;
    this.check(ctl);
    return this.hasPickaxe() ? null : why ?? 'none';
  }

  private async idle(ctl: SkillCtl): Promise<void> {
    await this.bot.waitForTicks(WAIT_TICKS);
    this.check(ctl);
  }

  private open(p: Vec3): boolean { return this.passable(p) && this.passable(p.offset(0, 1, 0)); }
  private standable(p: Vec3): boolean { return this.open(p) && this.solid(p.offset(0, -1, 0)); }
  private passable(p: Vec3): boolean { const b = this.bot.blockAt(p); return Boolean(b) && b!.boundingBox === 'empty' && !/^(lava|water)$/.test(b!.name); }
  private solid(p: Vec3): boolean { return this.bot.blockAt(p)?.boundingBox === 'block'; }

  private async walk(ctl: SkillCtl, to: Vec3, range: number, maxTicks: number): Promise<boolean> {
    const ok = await walkTo(this.bot, this.loco, to, { range, maxTicks, cancelled: () => ctl.token.cancelled });
    this.check(ctl);
    return ok;
  }
  private async aim(ctl: SkillCtl, p: Vec3): Promise<void> {
    await aimAt(this.bot, this.loco, p, () => ctl.token.cancelled);
    this.check(ctl);
  }
}

class Cancelled extends Error {}
/** the middle of a block's floor */
function center(p: Vec3): Vec3 { return p.offset(0.5, 0, 0.5); }
/** a tunnel cell's walls and ceiling (and the floor, which `ores` skips) */
const NEIGHBOURS: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
