/**
 * Gathering and crafting skill for `have` goals: runs the acquisition planner's next step against
 * the real world, one unit of work at a time (mine one block and pick up its drops, one craft, one
 * placement), and replans from the inventory after each unit. Restarting it (after a reflex, a
 * death, a restore) is resuming, because the plan is always derived from what we hold and see.
 *
 * Legitimate perception only: a block is a candidate only if a ray from our eyes reaches it
 * through air and see-through blocks (leaves, glass, plants), within 32 blocks; nothing behind
 * solid blocks (no x-ray). Locomotion stays the only writer of movement keys and camera: we ask it
 * to walk, then to look at the block, and dig or place without mineflayer's own instant look.
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import { Acquirer, countOf, type AcquireWorld, type Registry, type Step } from './acquire.ts';
import type { Channel, Skill, SkillCtl } from './arbiter.ts';
import { pitchTo, wrap, yawTo } from '../locomotion/motion.ts';

/** what the gather skill needs from locomotion */
export interface WorkMover {
  goTo(target: Vec3, opts?: { range?: number; xz?: boolean }): void;
  stop(): void;
  lookAt?(point: Vec3 | null): void;
  on(ev: string, fn: (...a: never[]) => void): unknown;
  removeListener(ev: string, fn: (...a: never[]) => void): unknown;
}

export type WorkLog =
  | { kind: 'mined'; block: string; pos: [number, number, number]; tool: string | null; ms: number }
  | { kind: 'crafted'; item: string; times: number }
  | { kind: 'placed'; block: string; pos: [number, number, number] }
  | { kind: 'plan'; steps: number; first: string; inv: Record<string, number> };

const REACH = 4.3; // vanilla block interaction range is 4.5 from the eyes; keep a margin
const SEE_RANGE = 32;
const TABLE_RANGE = 24; // a table we can see this close is worth walking back to (rather than making or carrying another)
const EYE = 1.62;
const MAX_UNITS = 400;
const CRAFT_SETTLE_TICKS = 6;
const MAX_IDLE_UNITS = 6; // units in a row that changed nothing in the inventory or world

const acquirers = new WeakMap<object, Acquirer>();
/** one planner per registry (the tables are read-only; per-agent state lives in the skill) */
export function acquirerFor(bot: Bot): Acquirer {
  const reg = bot.registry as unknown as Registry & object;
  let a = acquirers.get(reg);
  if (!a) { a = new Acquirer(reg); acquirers.set(reg, a); }
  return a;
}

class Cancelled extends Error {}

export class GatherSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  private token: SkillCtl['token'] | null = null;
  /** blocks we failed to reach or break this run (skip them) */
  private skip = new Set<string>();
  /** tables we put down: we know where they are without looking */
  private tables: Vec3[] = [];

  constructor(private bot: Bot, private loco: WorkMover, private item: string, private count: number, private onWork?: (w: WorkLog) => void) {}

  start(ctl: SkillCtl): void {
    this.token = ctl.token;
    void this.run(ctl).catch((err) => {
      if (err instanceof Cancelled || ctl.token.cancelled) return;
      ctl.fail(`gather: ${(err as Error).message}`);
    });
  }
  suspend(): void {
    this.token = null;
    if (this.bot.targetDigBlock) try { this.bot.stopDigging(); } catch { /* not digging */ }
    this.loco.lookAt?.(null);
    this.loco.stop();
  }
  cancel(): void { this.suspend(); }

  private check(ctl: SkillCtl): void { if (ctl.token.cancelled || this.token !== ctl.token) throw new Cancelled(); }

  private async run(ctl: SkillCtl): Promise<void> {
    const acq = acquirerFor(this.bot);
    let idle = 0;
    for (let unit = 0; unit < MAX_UNITS; unit++) {
      this.check(ctl);
      if (countOf(inventory(this.bot), this.item) >= this.count) { ctl.done(); return; }
      const world = this.world();
      const plan = acq.plan(this.item, this.count, inventory(this.bot), world);
      if (!plan.ok) { ctl.fail(plan.reason); return; }
      const step = plan.steps[0];
      if (!step) { ctl.done(); return; }
      this.onWork?.({ kind: 'plan', steps: plan.steps.length, first: describeStep(step), inv: inventory(this.bot) });
      const before = JSON.stringify(inventory(this.bot));
      const changed = await this.execute(ctl, step);
      idle = changed || JSON.stringify(inventory(this.bot)) !== before ? 0 : idle + 1;
      if (idle >= MAX_IDLE_UNITS) { ctl.fail('no_progress'); return; }
    }
    ctl.fail('too_long');
  }

  private async execute(ctl: SkillCtl, step: Step): Promise<boolean> {
    switch (step.kind) {
      case 'mine': {
        // gather the whole batch before replanning (a player chops the logs it needs, then crafts)
        const target = countOf(inventory(this.bot), step.item) + step.count;
        let any = false;
        while (countOf(inventory(this.bot), step.item) < target) {
          const ok = await this.mineOne(ctl, step.blocks, step.tool);
          if (ok === null) break; // nothing (more) we can see
          any ||= ok;
        }
        return any;
      }
      case 'craft': return this.craft(ctl, step.item, step.times, step.table);
      case 'place_table': return this.placeTable(ctl);
    }
  }

  // ---- perception -----------------------------------------------------------------------------

  private world(): AcquireWorld {
    const cache = new Map<string, number | null>();
    return {
      nearest: (blocks) => {
        const k = blocks.join(',');
        if (!cache.has(k)) { const b = this.visible(blocks, 1)[0]; cache.set(k, b ? b.position.offset(0.5, 0.5, 0.5).distanceTo(this.eye()) : null); }
        return cache.get(k)!;
      },
      tableNear: this.table() !== null,
    };
  }

  /** the nearest table we placed (still there) or can see, within TABLE_RANGE */
  private table(): Block | null {
    const me = this.bot.entity.position;
    this.tables = this.tables.filter((p) => this.bot.blockAt(p)?.name === 'crafting_table');
    const mine = this.tables.filter((p) => p.distanceTo(me) <= TABLE_RANGE).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    return (mine && this.bot.blockAt(mine)) || (this.visible(['crafting_table'], 1, TABLE_RANGE)[0] ?? null);
  }

  private eye(): Vec3 { return this.bot.entity.position.offset(0, EYE, 0); }

  /** Perceived blocks of these kinds, nearest first: in line of sight from our eyes. */
  private visible(names: string[], max: number, range = SEE_RANGE): Block[] {
    const ids = names.map((n) => this.bot.registry.blocksByName[n]?.id).filter((x): x is number => x !== undefined);
    if (!ids.length) return [];
    const eye = this.eye(), feet = this.bot.entity.position.y;
    // nearest first, lower blocks before higher ones (chop a trunk from the bottom up, as a player does)
    const score = (p: Vec3) => p.offset(0.5, 0.5, 0.5).distanceTo(eye) + 0.6 * Math.max(0, p.y - feet);
    const found = this.bot.findBlocks({ matching: ids, maxDistance: range, count: 256 })
      .filter((p) => !this.skip.has(p.toString()))
      .sort((a, b) => score(a) - score(b));
    const out: Block[] = [];
    for (const p of found) {
      if (lineOfSight(this.bot, eye, p)) { const b = this.bot.blockAt(p); if (b) out.push(b); }
      if (out.length >= max) break;
    }
    return out;
  }

  // ---- units of work --------------------------------------------------------------------------

  /** Mine the nearest visible block of these kinds and pick up what drops. null: none to mine. */
  private async mineOne(ctl: SkillCtl, names: string[], tool: string | null): Promise<boolean | null> {
    const block = this.visible(names, 1)[0];
    if (!block) return null;
    const key = block.position.toString();
    const centre = block.position.offset(0.5, 0.5, 0.5);
    if (centre.distanceTo(this.eye()) > REACH) {
      // stand beside it: the column (logs) or the block itself, horizontally
      const ok = await this.walk(ctl, new Vec3(centre.x, this.bot.entity.position.y, centre.z), 1.6, true);
      if (!ok || centre.distanceTo(this.eye()) > REACH) { this.skip.add(key); return false; }
    }
    await this.equipFor(block, tool);
    this.check(ctl);
    await this.aim(ctl, centre);
    const fresh = this.bot.blockAt(block.position);
    if (!fresh || !names.includes(fresh.name)) return false; // someone else took it
    const t0 = Date.now();
    try { await this.bot.dig(fresh, 'ignore'); } catch (err) { this.check(ctl); this.skip.add(key); throw err; }
    this.check(ctl);
    this.onWork?.({ kind: 'mined', block: fresh.name, pos: [block.position.x, block.position.y, block.position.z], tool: this.bot.heldItem?.name ?? null, ms: Date.now() - t0 });
    await this.collect(ctl, centre);
    return true;
  }

  /** Walk over the drops near `at` that didn't come to us on their own. */
  private async collect(ctl: SkillCtl, at: Vec3): Promise<void> {
    await this.bot.waitForTicks(8);
    for (let i = 0; i < 4; i++) {
      this.check(ctl);
      const me = this.bot.entity.position;
      const drop = Object.values(this.bot.entities)
        .filter((e) => e.name === 'item' && e.position.distanceTo(at) < 6)
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!drop) return;
      if (drop.position.distanceTo(me) < 1.2) { await this.bot.waitForTicks(5); if (this.bot.entities[drop.id]) await this.walk(ctl, drop.position, 0.3, false, 40); continue; }
      await this.walk(ctl, drop.position.clone(), 0.5, false, 80);
      await this.bot.waitForTicks(3);
    }
  }

  private async craft(ctl: SkillCtl, item: string, times: number, needTable: boolean): Promise<boolean> {
    let table: Block | null = null;
    if (needTable) {
      table = this.table();
      if (!table) throw new Error('no_table');
      const c = table.position.offset(0.5, 0.5, 0.5);
      if (c.distanceTo(this.eye()) > REACH) {
        await this.walk(ctl, new Vec3(c.x, this.bot.entity.position.y, c.z), 2.2, true);
        if (c.distanceTo(this.eye()) > REACH) { this.skip.add(table.position.toString()); return false; }
      }
      await this.aim(ctl, c);
    }
    const id = this.bot.registry.itemsByName[item]?.id;
    if (id === undefined) throw new Error(`unknown_item_${item}`);
    const recipe = this.bot.recipesFor(id, null, 1, table)[0];
    if (!recipe) throw new Error(`cant_craft_${item}`);
    // as many as the plan wants and what we hold allows (the plan merges every craft of this item)
    const inv = inventory(this.bot);
    const fit = Math.min(...recipe.delta.filter((d) => d.count < 0).map((d) => Math.floor((inv[this.bot.registry.items[d.id]?.name ?? ''] ?? 0) / -d.count)));
    times = Math.max(1, Math.min(times, fit));
    await this.bot.craft(recipe, times, table ?? undefined);
    this.onWork?.({ kind: 'crafted', item, times });
    // inventory crafting ends without a window sync, so our model can lag the server (leftovers
    // shown in the grid, a stale grid clicked into a button): resync, and empty the grid the way
    // vanilla does (closing the inventory) if anything is left in it
    if (!table) await this.syncInventory();
    await this.bot.waitForTicks(CRAFT_SETTLE_TICKS);
    this.check(ctl);
    return true;
  }

  private async placeTable(ctl: SkillCtl): Promise<boolean> {
    const spot = this.placeSpot();
    if (!spot) throw new Error('no_place_for_table');
    const it = this.bot.inventory.items().find((i) => i.name === 'crafting_table');
    if (!it) throw new Error('no_table_item');
    await this.bot.equip(it, 'hand');
    const below = this.bot.blockAt(spot.offset(0, -1, 0))!;
    await this.aim(ctl, spot.offset(0.5, 0.05, 0.5));
    const held = countOf(inventory(this.bot), 'crafting_table');
    await (this.bot as unknown as { _placeBlockWithOptions(b: Block, f: Vec3, o: object): Promise<void> })._placeBlockWithOptions(below, new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' });
    // the block update comes before the slot update: plan only once the table has left our hands
    for (let i = 0; i < 10 && countOf(inventory(this.bot), 'crafting_table') >= held; i++) await this.bot.waitForTicks(1);
    this.tables.push(spot.clone());
    this.onWork?.({ kind: 'placed', block: 'crafting_table', pos: [spot.x, spot.y, spot.z] });
    this.check(ctl);
    return true;
  }

  /** An air cell on solid ground 1-2 blocks from us, not where anyone stands, in front of us if possible. */
  private placeSpot(): Vec3 | null {
    const me = this.bot.entity.position;
    const fx = Math.floor(me.x), fy = Math.floor(me.y + 0.2), fz = Math.floor(me.z); // feet sit at 140.9999 as often as 141
    const fwd = new Vec3(-Math.sin(this.bot.entity.yaw), 0, -Math.cos(this.bot.entity.yaw));
    const occupied = Object.values(this.bot.entities).filter((e) => e.type === 'player' || e.type === 'mob').map((e) => `${Math.floor(e.position.x)},${Math.floor(e.position.z)}`);
    let best: Vec3 | null = null, bestScore = -Infinity;
    for (const dy of [0, -1, 1]) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      if (dx === 0 && dz === 0) continue;
      const p = new Vec3(fx + dx, fy + dy, fz + dz);
      if (occupied.includes(`${p.x},${p.z}`)) continue;
      const at = this.bot.blockAt(p), under = this.bot.blockAt(p.offset(0, -1, 0));
      if (!at || !under || at.boundingBox !== 'empty' || /water|lava/.test(at.name) || under.boundingBox !== 'block') continue;
      const d = Math.hypot(dx, dz);
      const score = (dx * fwd.x + dz * fwd.z) / d - Math.abs(d - 1.6) - 2 * Math.abs(dy);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best;
  }

  // ---- helpers --------------------------------------------------------------------------------

  private async syncInventory(): Promise<void> {
    const b = this.bot as unknown as { _syncWindow?: (w: unknown) => Promise<void> };
    const sync = async () => { if (b._syncWindow) await Promise.race([b._syncWindow(this.bot.inventory), this.bot.waitForTicks(20)]); };
    await sync();
    if ([1, 2, 3, 4].some((i) => this.bot.inventory.slots[i])) {
      this.bot.closeWindow(this.bot.inventory);
      await this.bot.waitForTicks(2);
      await sync();
    }
  }

  /** Walk until locomotion arrives (true), fails (false) or `maxTicks` pass. */
  private async walk(ctl: SkillCtl, to: Vec3, range: number, xz: boolean, maxTicks = 600): Promise<boolean> {
    this.loco.lookAt?.(null);
    const result = await new Promise<boolean>((resolve) => {
      let ticks = 0;
      const finish = (r: boolean) => { this.loco.removeListener('arrived', onArrived); this.loco.removeListener('failed', onFailed); this.bot.removeListener('physicsTick', onTick); resolve(r); };
      const onArrived = () => finish(true);
      const onFailed = () => finish(false);
      const onTick = () => { if (ctl.token.cancelled || ++ticks > maxTicks) finish(false); };
      this.loco.on('arrived', onArrived);
      this.loco.on('failed', onFailed);
      this.bot.on('physicsTick', onTick);
      this.loco.goTo(to, { range, xz });
    });
    this.check(ctl);
    this.loco.stop();
    return result;
  }

  /** Turn the camera (through locomotion's spring) onto a point; up to ~1 s. */
  private async aim(ctl: SkillCtl, p: Vec3): Promise<void> {
    if (!this.loco.lookAt) return;
    this.loco.lookAt(p);
    for (let i = 0; i < 20; i++) {
      const e = this.bot.entity, eye = this.eye();
      const dy = Math.abs(wrap(yawTo(eye.x, eye.z, p.x, p.z) - e.yaw));
      const dp = Math.abs(pitchTo(p.x - eye.x, p.y - eye.y, p.z - eye.z) - e.pitch);
      if (dy < 0.06 && dp < 0.08) return;
      await this.bot.waitForTicks(1);
      this.check(ctl);
    }
  }

  /** Hold the fastest tool we carry for this block (a required harvest tool if it needs one). */
  private async equipFor(block: Block, tool: string | null): Promise<void> {
    const e = this.bot.entity as unknown as { isInWater?: boolean; onGround: boolean };
    const time = (type: number | null) => block.digTime(type, false, Boolean(e.isInWater), !e.onGround, [], []);
    let best = this.bot.heldItem, bestT = time(best?.type ?? null);
    if (tool && best?.name !== tool) { best = null; bestT = Infinity; }
    for (const it of this.bot.inventory.items()) {
      if (tool && it.name !== tool && !acquirerFor(this.bot).toolsFor(block.name).includes(it.name)) continue;
      const t = time(it.type);
      if (t < bestT) { best = it; bestT = t; }
    }
    if (best && best !== this.bot.heldItem) await this.bot.equip(best, 'hand');
  }
}

export function inventory(bot: Bot): Record<string, number> {
  const inv: Record<string, number> = {};
  for (const it of bot.inventory?.items() ?? []) inv[it.name] = (inv[it.name] ?? 0) + it.count;
  return inv;
}

function describeStep(s: Step): string {
  return s.kind === 'mine' ? `mine ${s.count} ${s.item}` : s.kind === 'craft' ? `craft ${s.item} x${s.times}` : 'place table';
}

/**
 * Can we see block `p` from `eye`? Walks the voxels along rays to the block centre and to its open
 * faces (Amanatides & Woo); any full, non-see-through block before the target blocks a ray.
 */
export function lineOfSight(bot: Bot, eye: Vec3, p: Vec3): boolean {
  if (rayClear(bot, eye, p, p.offset(0.5, 0.5, 0.5))) return true;
  // a ray to the centre can graze a neighbour; a player sees the block if any open face shows
  for (const [dx, dy, dz] of FACES) {
    const n = bot.blockAt(p.offset(dx, dy, dz));
    if (n && n.boundingBox === 'block' && !n.transparent) continue;
    const face = p.offset(0.5 + dx * 0.45, 0.5 + dy * 0.45, 0.5 + dz * 0.45);
    if ((face.x - eye.x) * dx + (face.y - eye.y) * dy + (face.z - eye.z) * dz >= 0) continue; // faces away from us
    if (rayClear(bot, eye, p, face)) return true;
  }
  return false;
}

const FACES: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function rayClear(bot: Bot, eye: Vec3, p: Vec3, target: Vec3): boolean {
  const d = target.minus(eye);
  const len = d.norm();
  if (len < 1e-6) return true;
  const dir = d.scaled(1 / len);
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
  const step = [Math.sign(dir.x), Math.sign(dir.y), Math.sign(dir.z)];
  const next = (c: number, s: number, o: number, dv: number) => (s === 0 ? Infinity : ((s > 0 ? c + 1 - o : o - c) / Math.abs(dv)));
  let tMax = [next(x, step[0]!, eye.x, dir.x), next(y, step[1]!, eye.y, dir.y), next(z, step[2]!, eye.z, dir.z)];
  const tDelta = [step[0] ? 1 / Math.abs(dir.x) : Infinity, step[1] ? 1 / Math.abs(dir.y) : Infinity, step[2] ? 1 / Math.abs(dir.z) : Infinity];
  for (let i = 0; i < 200; i++) {
    if (x === p.x && y === p.y && z === p.z) return true;
    const ax = tMax[0]! < tMax[1]! ? (tMax[0]! < tMax[2]! ? 0 : 2) : tMax[1]! < tMax[2]! ? 1 : 2;
    if (tMax[ax]! > len) return true;
    if (ax === 0) x += step[0]!; else if (ax === 1) y += step[1]!; else z += step[2]!;
    tMax[ax]! += tDelta[ax]!;
    if (x === p.x && y === p.y && z === p.z) return true;
    const b = bot.blockAt(new Vec3(x, y, z));
    if (b && b.boundingBox === 'block' && !b.transparent) return false;
  }
  return false;
}
