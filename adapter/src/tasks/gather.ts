/**
 * Gathering and crafting skill for `have` goals: runs the acquisition planner's next step against
 * the real world, one unit of work at a time (mine one block and pick up its drops, one craft, one
 * placement), and replans from the inventory after each unit. Restarting it (after a reflex, a
 * death, a restore) is resuming, because the plan is always derived from what we hold and see.
 *
 * Legitimate perception only: a block is a candidate only if a ray from our eyes reaches it
 * through air and see-through blocks (leaves, glass, plants), within 32 blocks; nothing behind
 * solid blocks (no x-ray). When what we need is an ore none of which is in sight, we explore the
 * way a player does: tunnel into natural stone in a straight line from where we stand (later
 * tunnels branch off the earlier ones), and every block a tunnel opens up is then legitimately
 * seen. Locomotion stays the only writer of movement keys and camera: we ask it to walk, then to
 * look at the block, and dig or place without mineflayer's own instant look.
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import type { WorldMemory } from '../act/memory.ts';
import { Acquirer, countOf, FAMILIES, type AcquireWorld, type Plan, type Registry, type Step } from './acquire.ts';
import type { Channel, Skill, SkillCtl } from './arbiter.ts';
import { aimAt, blocksWithin, syncInventory, walkTo, type WorkMover } from '../act/body.ts';
import type { BlockClaims } from '../team/coordinator.ts';
import { builtReason, MADE } from '../act/built.ts';
import { dimOf, godFor, type FoundBlock } from '../act/god.ts';

export type { WorkMover };

export type WorkLog =
  | { kind: 'mined'; block: string; pos: [number, number, number]; tool: string | null; ms: number; /** it was someone's build: broken on purpose, and why it counts as one */ built?: string }
  /** a block it would have taken but left, being someone's build (act/built.ts) */
  | { kind: 'spared'; block: string; pos: [number, number, number]; why: string }
  | { kind: 'crafted'; item: string; times: number }
  | { kind: 'placed'; block: string; pos: [number, number, number] }
  | { kind: 'smelted'; item: string; count: number; fuel: string[]; ms: number }
  | { kind: 'explore'; from: [number, number, number]; dir: [number, number]; dug: number; found: boolean; stop: string }
  | { kind: 'revisit'; block: string; pos: [number, number, number]; seen: string; arrived: boolean }
  /** nothing it needs in sight: a hop overland to look (`found`: it saw some farther off and went for it) */
  | { kind: 'scout'; item: string; from: [number, number, number]; to: [number, number, number]; arrived: boolean; found: boolean }
  /** god mode: the world mod said where the nearest is, and it went there (`how`: walked, or dug its way) */
  | { kind: 'known'; item: string; block: string; pos: [number, number, number]; dist: number; exposed: boolean; how: 'walk' | 'dig'; arrived: boolean; ms: number }
  | { kind: 'plan'; steps: number; first: string; inv: Record<string, number> }
  /** travel that digs and places planned a route (act/travel.ts) */
  | { kind: 'travel_plan'; status: string; nodes: number; dig: number; place: number; ms: number; /** the steps with work: feet cell, cells dug, blocks placed (on ref + face) */ route: string[]; ruledOut?: string };

const REACH = 4.3; // vanilla block interaction range is 4.5 from the eyes; keep a margin
const SEE_RANGE = 32;
const TABLE_RANGE = 24; // a table we can see this close is worth walking back to (rather than making or carrying another)
const EYE = 1.62;
const MAX_UNITS = 400;
const CRAFT_SETTLE_TICKS = 6;
const MAX_IDLE_UNITS = 6; // units in a row that changed nothing in the inventory or world
const SMELT_TICKS = 200; // vanilla furnace: 10 s an item
/** natural blocks a tunnel may go through (never planks, cobblestone, bricks: those are someone's build) */
const TUNNEL = /^(stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|coarse_dirt|gravel|(deepslate_)?\w+_ore|grass_block|podzol|mycelium|rooted_dirt|moss_block|sand|red_sand|sandstone|red_sandstone|clay|terracotta|(white|orange|yellow|red|brown|light_gray)_terracotta|snow_block)$/;
/** the ground over the rock: with no rock in sight, a staircase goes down through it */
const SOIL = /^(dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|moss_block|sand|red_sand|sandstone|red_sandstone|clay|terracotta|(white|orange|yellow|red|brown|light_gray)_terracotta|gravel|snow_block)$/;
const FLUID = /^(lava|water)$/;
/** what a tunnel is plugged with when it opens onto water or lava: what mining leaves us */
const PLUG = /^(cobblestone|cobbled_deepslate|dirt|stone|deepslate|andesite|diorite|granite|tuff|netherrack)$/;
/** where each ore is most common (1.18+ generation, https://minecraft.wiki/w/Ore): a tunnel steps down towards it */
const ORE_Y: Record<string, number> = { coal_ore: 96, copper_ore: 48, iron_ore: 16, gold_ore: -16, lapis_ore: 0, redstone_ore: -58, diamond_ore: -58, emerald_ore: 232 };
/** what a tunnel starts into */
const ROCK = /^(stone|deepslate|granite|diorite|andesite|tuff|calcite)$/;
const TUNNEL_LEN = 24; // cells along the first tunnel
const BRANCH_LEN = 8; // cells along a branch off it
const BRANCH_EVERY = 3; // cells between branches (two blocks of rock between them, as in branch mining)
const EXPLORE_DIG_BUDGET = 192; // tunnel blocks dug per gather run before we say we can't find any
const EXPLORE_TRIES = 8;
const DESCENT_STEP = 3; // blocks down (and as many along) per planned descent toward ore depth
const DESCENT_FAILS = 3;
const ROCK_DIG = 3; // how far down a step toward rock under the soil goes (DESCENT_STEP each) // planned descents in a row that got nowhere before it falls back to its own staircase
const SCOUT_HOP = 40; // blocks per overland hop when nothing it needs is in sight
const SCOUT_HOPS = 12; // hops per gather run (~500 blocks) before it says there is none around
const SCOUT_SEE = 64; // how far it looks for what it needs between hops (loaded chunks, line of sight)
const GOD_RANGE = 512; // god mode: how far the world mod searches
const GOD_OPEN_FIRST = 96; // god mode: one with an open face this close is taken over a nearer buried one (walking beats digging)
const GOD_LEVEL_BAND = 12; // god mode: open blocks within this many blocks of our feet's height are looked for first
const DIG_LEG = 5; // god mode: blocks along each axis per planned dig leg toward a known block
const DIG_LEGS = 24; // legs per dig toward one block
const GOD_TRIES = 8; // god mode: known targets tried per run before falling back to looking
const GOD_NEAR_FAILED = 4; // god mode: a known target this close to one it couldn't reach is the same patch: skip it
const GOD_DIG_NEAR = 6; // god mode: a buried one this close is dug to before walking to an open one (the stone under the soil)
const LOG = /(^|_)(log|stem)$/;
const SPARE_LOGS = 2;
const STAIR_MAX = 96; // steps of a direct staircase toward a known block
const STAIR_STALL = 6; // steps without getting nearer before a direct staircase gives up
const UNSEEN_DIST = 64; // planning as if a source out of sight were this far (which step is in sight now)
const PACK_RANGE = 8; // a table or furnace it placed this close is taken along when it leaves for somewhere far

const acquirers = new WeakMap<object, Acquirer>();
/** one planner per registry (the tables are read-only; per-agent state lives in the skill) */
export function acquirerFor(bot: Bot): Acquirer {
  const reg = bot.registry as unknown as Registry & object;
  let a = acquirers.get(reg);
  if (!a) { a = new Acquirer(reg); acquirers.set(reg, a); }
  return a;
}

class Cancelled extends Error {}
/** get within `range` of `target()`, digging and placing on the way; throws saying why it can't */
export type Travel = (target: () => Vec3, range: number, stopped: () => boolean) => Promise<void>;

const STATIONS = new Set(['crafting_table', 'furnace']);

export class GatherSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  private token: SkillCtl['token'] | null = null;
  /** blocks we failed to reach or break this run (skip them) */
  private skip = new Set<string>();
  /** tables and furnaces we put down: we know where they are without looking */
  private placed: Record<'crafting_table' | 'furnace', Vec3[]> = { crafting_table: [], furnace: [] };
  /** a furnace we loaded and haven't emptied (its contents are ours, even after an interruption) */
  private loaded: Vec3 | null = null;
  private explored = 0;
  private explores = 0;
  private scouted = 0;
  private descentFails = 0;
  private descentDir: [number, number] | null = null;
  /** the scouting heading (radians): straight on, a quarter turn when the way is blocked */
  private heading: number | null = null;
  /** the first tunnel's heading and the cells we walked along it; branches leave from those */
  private mainDir: [number, number] | null = null;
  private mainCells: Vec3[] = [];
  private branches = 0;
  /** the main staircase can't go further down (it met something it won't dig): branch from it instead */
  private bottomed = false;
  /** the tunnel behind us is blocked for the night (sealBehind), once a run */
  private sealedBehind = false;
  /** places the server refused a block at */
  private badSpots = new Set<string>();
  /** remembered ores we already walked back to this run */
  private revisited = new Set<string>();
  /** god mode: known targets already tried this run */
  private godTried = new Set<string>();
  /** god mode: known targets it went for and couldn't reach this run */
  private godFailed: Vec3[] = [];
  /** blocks it left this run as someone's build (said once each) */
  private spared = new Set<string>();

  /** `claims`: a team's block reservations (team/coordinator.ts): blocks a teammate is working at are left to them */
  /** `travel`: digging and placing travel (act/travel.ts, the agent's hands): how it steps down toward ore depth */
  constructor(private bot: Bot, private loco: WorkMover, private item: string, private count: number, private onWork?: (w: WorkLog) => void, private claims?: BlockClaims | null, private travel?: Travel) {}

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
      if (this.loaded) { await this.emptyFurnace(ctl); continue; }
      const world = this.world();
      let plan = acq.plan(this.item, this.count, inventory(this.bot), world);
      if (!plan.ok && plan.missing) {
        // gather what is here before going for what isn't: the plan needs every source in sight at once, so
        // walking from the iron to the trees and back it forgot each (natural seed -797082077454604, 2026-11-30)
        const here = this.stepInSight(acq, world);
        if (here && (await this.execute(ctl, here))) { idle = 0; continue; }
        // an ore we can't see: get the pickaxe it needs, then dig for it
        const ores = acq.sources(plan.missing).filter((b) => b.endsWith('_ore'));
        const tools = ores.length ? acq.toolsFor(ores[0]!) : [];
        const held = tools.some((t) => (inventory(this.bot)[t] ?? 0) > 0);
        if (ores.length && tools.length && !held) {
          const tp = acq.plan(tools[0]!, 1, inventory(this.bot), world);
          if (tp.ok) plan = tp;
        } else if (ores.length) {
          // god mode: the world mod knows where the nearest is
          if (await this.goToKnown(ctl, ores, plan.missing)) { idle = 0; continue; }
          // one it saw before (act/memory.ts): go back to it before digging blind; gone, it is forgotten and the next is tried
          if (await this.revisit(ctl, ores)) { idle = 0; continue; }
          let dug = false;
          while (!dug && this.explored < EXPLORE_DIG_BUDGET && this.explores < EXPLORE_TRIES) dug = await this.explore(ctl, ores);
          if (dug) { idle = 0; continue; }
        } else {
          const natural = (p: Plan & { ok: false }) => [...new Set((p.unseen ?? (p.missing ? [p.missing] : [])).flatMap((m) => acq.sources(m)))].filter((b) => !b.endsWith('_ore') && !MADE.test(b));
          const want = natural(plan);
          // rock under the soil (a forest, a plain): with the pickaxe it needs, dig down to it, as a player does; anything else: go and look
          const rock = want.filter((b) => ROCK.test(b));
          const rockTools = rock.length ? acq.toolsFor(rock[0]!) : [];
          const tp = rockTools.length && !rockTools.some((t) => (inventory(this.bot)[t] ?? 0) > 0) ? acq.plan(rockTools[0]!, 1, inventory(this.bot), world) : null;
          if (tp?.ok) plan = tp;
          else if (tp && (await this.goToKnown(ctl, natural(tp), tp.missing ?? rockTools[0]!))) { idle = 0; continue; }
          else if (tp && (await this.scout(ctl, natural(tp), tp.missing ?? rockTools[0]!))) { idle = 0; continue; }
          else if (await this.goToKnown(ctl, want, plan.missing)) { idle = 0; continue; }
          else if (!tp && rock.length && (await this.descend(ctl, rock, Math.floor(this.bot.entity.position.y) - ROCK_DIG))) { idle = 0; continue; }
          else if (await this.scout(ctl, want, plan.missing)) { idle = 0; continue; }
        }
      }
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

  /** A mine step of the whole plan (as if every source were in sight) whose blocks are in sight and whose tool it holds. */
  private stepInSight(acq: Acquirer, world: AcquireWorld): Step | null {
    const p = acq.plan(this.item, this.count, inventory(this.bot), { ...world, nearest: (b) => world.nearest(b) ?? UNSEEN_DIST });
    if (!p.ok) return null;
    const inv = inventory(this.bot);
    return p.steps.find((st) => st.kind === 'mine' && (!st.tool || (inv[st.tool] ?? 0) > 0) && world.nearest(st.blocks) !== null) ?? null;
  }

  /**
   * Leaving for somewhere far: take the table and furnace it put down here, as a player does, rather than
   * come back for wood (natural seed -1141228618261740, 2026-11-30: 3 planks short of a table by the iron, it
   * spent 4 game minutes going up for a log).
   */
  private async pack(ctl: SkillCtl, to: Vec3): Promise<void> {
    if (this.bot.entity.position.distanceTo(to) <= TABLE_RANGE) return;
    for (const name of ['crafting_table', 'furnace'] as const) {
      if (name === 'furnace' && (this.loaded || !this.bot.inventory.items().some((i) => i.name.endsWith('_pickaxe')))) continue;
      for (const p of [...this.placed[name]]) {
        const b = this.bot.blockAt(p);
        if (b?.name !== name || p.distanceTo(this.bot.entity.position) > PACK_RANGE || !(await this.approach(ctl, b))) continue;
        await this.equipFor(b, null);
        await this.bot.dig(b, 'ignore');
        this.check(ctl);
        this.placed[name] = this.placed[name].filter((q) => !q.equals(p));
        this.onWork?.({ kind: 'mined', block: name, pos: [p.x, p.y, p.z], tool: this.bot.heldItem?.name ?? null, ms: 0 });
        await this.collect(ctl, p.offset(0.5, 0.5, 0.5));
      }
    }
  }

  private async execute(ctl: SkillCtl, step: Step): Promise<boolean> {
    switch (step.kind) {
      case 'mine': {
        // gather the whole batch before replanning (a player chops the logs it needs, then crafts)
        // wood for something else: two logs spare, as a player chops a few more than the recipe (a table or fuel by the ore, not a trip back up)
        const spare = LOG.test(step.item) && !LOG.test(this.item) ? SPARE_LOGS : 0;
        const target = countOf(inventory(this.bot), step.item) + step.count + spare;
        let any = false;
        while (countOf(inventory(this.bot), step.item) < target) {
          const ok = await this.mineOne(ctl, step.blocks, step.tool);
          if (ok === null) break; // nothing (more) we can see
          any ||= ok;
        }
        return any;
      }
      case 'craft': return this.craft(ctl, step.item, step.times, step.table);
      case 'smelt': return this.smelt(ctl, step);
      case 'place': return this.place(ctl, step.block);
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
      tableNear: this.station('crafting_table') !== null,
      furnaceNear: this.station('furnace') !== null,
    };
  }

  /** the nearest table or furnace we placed (still there) or can see, within TABLE_RANGE */
  private station(name: 'crafting_table' | 'furnace'): Block | null {
    const me = this.bot.entity.position;
    this.placed[name] = this.placed[name].filter((p) => this.bot.blockAt(p)?.name === name);
    // one it couldn't get back to (skipped) is no use: it makes another
    const mine = this.placed[name].filter((p) => p.distanceTo(me) <= TABLE_RANGE && !this.skip.has(p.toString())).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    return (mine && this.bot.blockAt(mine)) || (this.visible([name], 1, TABLE_RANGE, true)[0] ?? null);
  }

  private eye(): Vec3 { return this.bot.entity.position.offset(0, EYE, 0); }

  /** Perceived blocks of these kinds, nearest first: in line of sight from our eyes. `use`: to use where they stand (a table), not to mine */
  private visible(names: string[], max: number, range = SEE_RANGE, use = false): Block[] {
    const want = new Set(names.filter((n) => this.bot.registry.blocksByName[n]));
    if (!want.size) return [];
    const eye = this.eye(), feet = this.bot.entity.position.y;
    // a teammate's tree or rock face is theirs (a shared table or furnace isn't)
    const team = Boolean(this.claims) && !names.some((n) => STATIONS.has(n));
    // nearest first, lower blocks before higher ones (chop a trunk from the bottom up, as a player does)
    const score = (p: Vec3) => p.offset(0.5, 0.5, 0.5).distanceTo(eye) + 0.6 * Math.max(0, p.y - feet);
    // take every one in range: buried ones (the dirt under our feet) would crowd out the ones in
    // view, so drop those with no open face before any ray
    const found = blocksWithin(this.bot, (n) => want.has(n), range)
      .filter((p) => !this.skip.has(p.toString()) && !(team && this.claims!.taken([p.x, p.y, p.z])) && this.exposed(p) && !this.byLava(p, eye))
      .sort((a, b) => score(a) - score(b));
    const out: Block[] = [];
    for (const p of found) {
      if (!lineOfSight(this.bot, eye, p)) continue;
      const b = this.bot.blockAt(p);
      // a table or furnace is used where it stands; anything to be mined must not be someone's build
      if (!b || (!use && this.spare(b))) continue;
      out.push(b);
      if (out.length >= max) break;
    }
    return out;
  }

  /** it is someone's build: leave it (and log that once); false: it may be mined */
  private spare(b: Block): boolean {
    const why = builtReason(this.bot, b.position);
    if (!why) return false;
    const k = b.position.toString();
    if (!this.spared.has(k)) { this.spared.add(k); this.onWork?.({ kind: 'spared', block: b.name, pos: [b.position.x, b.position.y, b.position.z], why }); }
    return true;
  }

  /** it touches lava we can see: a player leaves it (mining it lets the lava out; its drop lands by the lava) */
  private byLava(p: Vec3, eye: Vec3): boolean {
    return FACES.some(([dx, dy, dz]) => { const q = p.offset(dx, dy, dz); return this.bot.blockAt(q)?.name === 'lava' && lineOfSight(this.bot, eye, q); });
  }

  /** some face of the block borders air or a see-through block (else nobody can see it) */
  private exposed(p: Vec3): boolean {
    return FACES.some(([dx, dy, dz]) => { const n = this.bot.blockAt(p.offset(dx, dy, dz)); return !n || n.boundingBox !== 'block' || n.transparent; });
  }

  // ---- units of work --------------------------------------------------------------------------

  /** Mine the nearest visible block of these kinds and pick up what drops. null: none to mine. */
  private async mineOne(ctl: SkillCtl, names: string[], tool: string | null): Promise<boolean | null> {
    const block = this.visible(names, 1)[0];
    if (!block) return null;
    const key = block.position.toString();
    this.claims?.reserve([block.position.x, block.position.y, block.position.z]);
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
    if (!fresh || !names.includes(fresh.name) || this.spare(fresh)) return false;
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
      table = this.station('crafting_table');
      if (!table) throw new Error('no_table');
      if (!(await this.approach(ctl, table))) return false;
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

  /** Walk into reach of a block we use (table, furnace) and look at it. false: can't reach it. */
  private async approach(ctl: SkillCtl, b: Block): Promise<boolean> {
    const c = b.position.offset(0.5, 0.5, 0.5);
    if (c.distanceTo(this.eye()) > REACH) await this.walk(ctl, new Vec3(c.x, this.bot.entity.position.y, c.z), 2.2, true);
    // beside it on the map but above or below it (on a ledge, in a tunnel): walk to the block itself
    if (c.distanceTo(this.eye()) > REACH) await this.walk(ctl, c, 3, false);
    if (c.distanceTo(this.eye()) > REACH) { this.skip.add(b.position.toString()); return false; }
    await this.aim(ctl, c);
    return true;
  }

  /**
   * Smelt: load the furnace with the input and fuel, wait beside it as a player would, take the
   * output. If we are interrupted while it cooks, `loaded` brings us back to empty it first.
   */
  private async smelt(ctl: SkillCtl, step: Extract<Step, { kind: 'smelt' }>): Promise<boolean> {
    const f = this.station('furnace');
    if (!f) throw new Error('no_furnace');
    if (!(await this.approach(ctl, f))) return false;
    const carried = (item: string) => this.bot.inventory.items().filter((i) => (FAMILIES[item] ? FAMILIES[item]!(i.name) : i.name === item)).sort((a, b) => b.count - a.count)[0];
    const input = carried(step.input);
    if (!input) return false;
    const t0 = Date.now();
    const furnace = await this.bot.openFurnace(f);
    try {
      if (furnace.outputItem()) await furnace.takeOutput();
      const n = Math.min(step.times, input.count);
      await furnace.putInput(input.type, null, n);
      this.loaded = f.position.clone();
      this.check(ctl);
      // one fuel at a time in the slot; the next goes in when the last is used up
      const fuels = step.fuel.map((x) => ({ ...x }));
      const refuel = async () => {
        if (furnace.fuelItem()) return;
        const next = fuels.find((x) => x.count > 0 && carried(x.item));
        if (!next) return;
        const it = carried(next.item)!;
        const k = Math.min(it.count, next.count);
        await furnace.putFuel(it.type, null, k);
        next.count -= k;
      };
      await this.waitFurnace(ctl, furnace, n, refuel);
    } finally { furnace.close(); }
    this.onWork?.({ kind: 'smelted', item: step.item, count: step.times, fuel: step.fuel.map((x) => `${x.item}x${x.count}`), ms: Date.now() - t0 });
    return true;
  }

  /** Wait until the furnace has cooked everything in it (or stopped: out of fuel), then take the output. */
  private async waitFurnace(ctl: SkillCtl, furnace: Awaited<ReturnType<Bot['openFurnace']>>, n: number, refuel?: () => Promise<void>): Promise<void> {
    let lastProgress = Date.now(), lastIn = furnace.inputItem()?.count ?? 0;
    for (let t = 0; t < (n + 1) * SMELT_TICKS; t += 10) {
      await refuel?.();
      await this.bot.waitForTicks(10);
      this.check(ctl);
      const left = furnace.inputItem()?.count ?? 0;
      if (left !== lastIn) { lastIn = left; lastProgress = Date.now(); }
      if (left === 0) break;
      if (Date.now() - lastProgress > (SMELT_TICKS / 20 + 3) * 1000) break; // nothing cooked for a whole item's time: out of fuel
    }
    await this.bot.waitForTicks(2);
    if (furnace.outputItem()) await furnace.takeOutput();
    if (!furnace.inputItem()) this.loaded = null;
  }

  /** Go back to a furnace we loaded (after an interruption) and take what it has cooked. */
  private async emptyFurnace(ctl: SkillCtl): Promise<void> {
    const b = this.loaded && this.bot.blockAt(this.loaded);
    if (!b || b.name !== 'furnace' || !(await this.approach(ctl, b))) { this.loaded = null; return; }
    const furnace = await this.bot.openFurnace(b);
    try { await this.waitFurnace(ctl, furnace, furnace.inputItem()?.count ?? 0); } finally { furnace.close(); }
    this.loaded = null;
  }

  private async place(ctl: SkillCtl, name: 'crafting_table' | 'furnace'): Promise<boolean> {
    const spot = this.placeSpot() ?? await this.makeSpot(ctl);
    if (!spot) throw new Error(`no_place_for_${name}`);
    const it = this.bot.inventory.items().find((i) => i.name === name);
    if (!it) throw new Error(`no_${name}_item`);
    await this.bot.equip(it, 'hand');
    const below = this.bot.blockAt(spot.offset(0, -1, 0))!;
    await this.aim(ctl, spot.offset(0.5, 0.05, 0.5));
    const held = countOf(inventory(this.bot), name);
    try {
      await (this.bot as unknown as { _placeBlockWithOptions(b: Block, f: Vec3, o: object): Promise<void> })._placeBlockWithOptions(below, new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' });
    } catch (err) {
      // refused (someone stepped there, the face out of reach): try another spot next unit
      this.check(ctl);
      this.badSpots.add(spot.toString());
      if (this.badSpots.size > 6) throw err;
      return false;
    }
    // the block update comes before the slot update: plan only once the block has left our hands
    for (let i = 0; i < 10 && countOf(inventory(this.bot), name) >= held; i++) await this.bot.waitForTicks(1);
    this.placed[name].push(spot.clone());
    this.onWork?.({ kind: 'placed', block: name, pos: [spot.x, spot.y, spot.z] });
    this.check(ctl);
    return true;
  }

  /** An air cell on solid ground 1-2 blocks from us, not where anyone stands, in front of us if possible. */
  /** No room around (a 1x2 tunnel): dig a natural block beside our feet open and put it there, as a player does. */
  private async makeSpot(ctl: SkillCtl): Promise<Vec3 | null> {
    const me = this.bot.entity.position, f = new Vec3(Math.floor(me.x), Math.floor(me.y + 0.2), Math.floor(me.z));
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const p = f.offset(dx, 0, dz);
      if (this.badSpots.has(p.toString()) || !this.solid(p.offset(0, -1, 0)) || this.nearFluid(p)) continue;
      if (p.offset(0.5, 0.5, 0.5).distanceTo(this.eye()) > REACH || (await this.digCell(ctl, p)) === 'blocked') continue;
      if (this.bot.blockAt(p)?.boundingBox === 'empty') return p;
    }
    return null;
  }

  private placeSpot(): Vec3 | null {
    const me = this.bot.entity.position;
    const fx = Math.floor(me.x), fy = Math.floor(me.y + 0.2), fz = Math.floor(me.z); // feet sit at 140.9999 as often as 141
    const fwd = new Vec3(-Math.sin(this.bot.entity.yaw), 0, -Math.cos(this.bot.entity.yaw));
    const occupied = Object.values(this.bot.entities).filter((e) => e.type === 'player' || e.type === 'mob').map((e) => `${Math.floor(e.position.x)},${Math.floor(e.position.z)}`);
    // never between us and ore in sight (in a tunnel the cell ahead is the way to the ore it just found)
    const eye = this.eye();
    const ores = blocksWithin(this.bot, (n) => n.endsWith('_ore'), 8).filter((o) => lineOfSight(this.bot, eye, o)).map((o) => o.offset(0.5, 0.5, 0.5));
    const inTheWay = (p: Vec3) => ores.some((o) => {
      const c = p.offset(0.5, 0.5, 0.5), d = o.minus(eye), t = Math.max(0, Math.min(1, c.minus(eye).dot(d) / d.dot(d)));
      return c.distanceTo(eye.plus(d.scaled(t))) < 0.9;
    });
    let best: Vec3 | null = null, bestScore = -Infinity;
    for (const dy of [0, -1, 1]) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      if (dx === 0 && dz === 0) continue;
      const p = new Vec3(fx + dx, fy + dy, fz + dz);
      if (occupied.includes(`${p.x},${p.z}`) || this.badSpots.has(p.toString()) || inTheWay(p)) continue;
      const at = this.bot.blockAt(p), under = this.bot.blockAt(p.offset(0, -1, 0));
      if (!at || !under || at.boundingBox !== 'empty' || /water|lava/.test(at.name) || under.boundingBox !== 'block') continue;
      const d = Math.hypot(dx, dz);
      const score = (dx * fwd.x + dz * fwd.z) / d - Math.abs(d - 1.6) - 2 * Math.abs(dy);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best;
  }

  // ---- exploring ------------------------------------------------------------------------------

  /**
   * Dig for an ore we can't see. The first tunnel goes straight into the nearest rock wall in sight
   * (through the face we see, as a player digs into a wall), stepping down through rock while above
   * the ore's usual height; then branch mining: short branches off it, left and right in turn,
   * every few cells. true: we dug something (look again).
   */
  private async explore(ctl: SkillCtl, ores: string[]): Promise<boolean> {
    const me = this.bot.entity.position;
    const fy = Math.floor(me.y + 0.2);
    this.explores++;
    if (this.mainDir) {
      const [mx, mz] = this.mainDir;
      // a staircase still well above where the ore lies: keep going down before branching off it
      const end = this.mainCells.at(-1), deep = Math.min(...ores.map((o) => ORE_Y[o.replace(/^deepslate_/, '')] ?? 16));
      if (end && end.y > deep + 8 && !this.bottomed) {
        const cells: Vec3[] = [];
        if (await this.tunnel(ctl, this.mainDir, [], ores, end, TUNNEL_LEN, cells, { descend: true, soil: true })) { this.mainCells.push(...cells); return true; }
        this.bottomed = true;
      }
      const i = this.branches;
      // branch points from its deepest stretch (a staircase's upper cells are far above the ore)
      const low = Math.min(...this.mainCells.map((c) => c.y)), floor = this.mainCells.filter((c) => c.y <= low + 1);
      const at = floor[BRANCH_EVERY - 1 + BRANCH_EVERY * Math.floor(i / 2)] ?? (i === 0 && floor.length ? floor.at(-1) : undefined);
      if (at) { this.branches++; return this.tunnel(ctl, i % 2 === 0 ? [-mz, mx] : [mz, -mx], [], ores, at, BRANCH_LEN); }
      // no branch point left on a short main tunnel: extend it (re-walking its last branches finds nothing new)
      const last = this.mainCells.at(-1);
      const cells: Vec3[] = [];
      if (last && (await this.tunnel(ctl, this.mainDir, [], ores, last, TUNNEL_LEN, cells))) { this.mainCells.push(...cells); return true; }
      // it can't go on: start a new main tunnel from where we stand
      this.mainDir = null; this.mainCells = []; this.branches = 0; this.bottomed = false;
    }
    const rock = Object.keys(this.bot.registry.blocksByName).filter((n) => ROCK.test(n));
    const near = this.visible(rock, 64, 16).filter((b) => b.position.y >= fy - 1 && b.position.y <= fy + 1);
    const oreDepth = Math.min(...ores.map((o) => ORE_Y[o.replace(/^deepslate_/, '')] ?? 16)) + 8;
    if (!near.length) {
      // no rock at our height: step down the way travel digs first (it walks caves and keeps off water and sand)
      if (await this.descend(ctl, ores, oreDepth)) return true;
      // no rock at our height (a grassy plain, a savanna, a hillside of dirt): a staircase down
      // through the ground until rock, the way we face first, as a player digs down to mine
      const yaw = this.bot.entity.yaw, ahead = ([dx, dz]: [number, number]) => -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
      const facing = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>).sort((a, b) => ahead(b) - ahead(a));
      for (const dir of facing) {
        const cells: Vec3[] = [];
        if (await this.tunnel(ctl, dir, [], ores, null, TUNNEL_LEN, cells, { soil: true })) { this.mainDir = dir; this.mainCells = cells; return true; }
      }
      this.logExplore(me.floored(), [0, 0], 0, 'no_rock_in_sight');
      return false;
    }
    // into the nearest wall (rock at feet and head height, not a one-block rim) through its open
    // side that faces us most, with no wall the way we face; then the other ways
    const isRock = (p: Vec3) => ROCK.test(this.bot.blockAt(p)?.name ?? '');
    const wall = near.find((x) => x.position.y === fy && isRock(x.position.offset(0, 1, 0)))?.position;
    const eye = this.eye(), yaw = this.bot.entity.yaw;
    const score = ([dx, dz]: [number, number]) => !wall
      ? -Math.sin(yaw) * dx - Math.cos(yaw) * dz
      : (this.solid(wall.offset(-dx, 0, -dz)) ? -100 : 0) + (wall.x + 0.5 - eye.x) * dx + (wall.z + 0.5 - eye.z) * dz;
    const dirs = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>).sort((a, b) => score(b) - score(a));
    for (const dir of dirs) {
      const cells: Vec3[] = [];
      if (await this.tunnel(ctl, dir, near, ores, null, TUNNEL_LEN, cells)) { this.mainDir = dir; this.mainCells = cells; return true; }
    }
    // no tunnel would start here: step down the way travel digs
    return this.descend(ctl, ores, oreDepth);
  }

  /**
   * One 1x2 tunnel heading `dir`, dug and walked into, stepping down a level a step while we are
   * above where the ore is usually found and the rock below allows; stops when one of `ores`
   * comes into sight, at fluid, a drop, a block that isn't natural, the open air, or its length.
   */
  private async tunnel(ctl: SkillCtl, dir: [number, number], near: Block[], ores: string[], from: Vec3 | null, len: number, walked: Vec3[] = [], o: { soil?: boolean; descend?: boolean } = {}): Promise<boolean> {
    const descend = o.descend ?? !from; // branches stay level; a main tunnel steps down
    const me = this.bot.entity.position;
    const fy = Math.floor(me.y + 0.2);
    const targetY = Math.min(...ores.map((o) => ORE_Y[o.replace(/^deepslate_/, '')] ?? 16));
    // from a given cell (a branch), else the nearest rock at our height that lies that way, else where we stand
    const ahead = from ? undefined : near.find((b) => { if (b.position.y < fy) return false; const o = b.position.offset(0.5, 0, 0.5).minus(me); return o.x * dir[0] + o.z * dir[1] > Math.abs(o.x * dir[1] - o.z * dir[0]); });
    const start = from ? from.offset(dir[0], 0, dir[1]) : ahead?.position ?? new Vec3(Math.floor(me.x) + dir[0], fy, Math.floor(me.z) + dir[1]);
    let cur = from ? from.clone() : new Vec3(start.x - dir[0], fy, start.z - dir[1]);
    if (!from && (!this.passable(cur) || !this.passable(cur.offset(0, 1, 0)) || !this.solid(cur.offset(0, -1, 0)))) cur = new Vec3(Math.floor(me.x), fy, Math.floor(me.z));
    if (cur.offset(0.5, 0, 0.5).distanceTo(me) > 0.8 && !(await this.walk(ctl, cur.offset(0.5, 0, 0.5), 0.45, false, 300))) { this.logExplore(start, dir, 0, 'cant_reach_start'); return false; }
    let dug = 0, open = 0, stop = 'length';
    for (let k = 0; k < len && this.explored < EXPLORE_DIG_BUDGET; k++) {
      let next = cur.offset(dir[0], 0, dir[1]);
      // a step down: rock (not soil, which may be a thin layer over nothing) under the next cell, and ground under that
      const under = this.bot.blockAt(next.offset(0, -1, 0))?.name ?? '';
      const down = descend && cur.y > targetY && (ROCK.test(under) || under.endsWith('_ore') || (o.soil && SOIL.test(under))) && this.solid(next.offset(0, -2, 0));
      const cells = down ? [next.offset(0, 1, 0), next, next.offset(0, -1, 0)] : [next.offset(0, 1, 0), next];
      if (down) next = next.offset(0, -1, 0);
      else if (!this.solid(next.offset(0, -1, 0))) { stop = 'drop'; break; }
      let opened = 0;
      for (const cell of cells) {
        const r = await this.digCell(ctl, cell);
        if (r === 'blocked') { stop = `not_natural:${this.bot.blockAt(cell)?.name ?? 'unloaded'}`; break; }
        if (r === 'dug') opened++;
      }
      if (stop !== 'length') break;
      dug += opened; this.explored += opened;
      if (cells.some((c) => this.nearFluid(c))) { stop = 'fluid'; await this.plug(ctl, cells); break; }
      open = opened ? 0 : open + 1;
      if (open >= 2 && dug > 0) { stop = 'open_air'; break; } // came out the other side
      if (open >= 4) { stop = 'open'; break; } // walking an open way (or our own tunnel), not digging
      if (!(await this.walk(ctl, next.offset(0.5, 0, 0.5), 0.45, false, 100))) { stop = 'cant_step'; break; }
      const prev = cur;
      cur = next;
      if (opened && !this.sealedBehind && this.night()) await this.sealBehind(ctl, prev, cur);
      if (opened) walked.push(cur.clone());
      if (this.visible(ores, 1)[0]) { stop = 'found'; break; }
    }
    this.logExplore(start, dir, dug, stop);
    return dug > 0 || stop === 'found';
  }

  /**
   * Well above where the ore lies and its own staircase can't start (no rock at its height, no tunnel would start): step down toward it the way travel
   * digs (pathfinder's dig moves: no digging beside water or lava or under sand and gravel, never through a
   * build), DESCENT_STEP down and as many along, the same way while that works, a quarter turn when not.
   * Caves on the way are walked, not dug. false: at depth, no travel, or it got nowhere DESCENT_FAILS times.
   */
  private async descend(ctl: SkillCtl, want: string[], deep: number): Promise<boolean> {
    const fy = Math.floor(this.bot.entity.position.y + 0.2);
    if (!this.travel || this.mainDir || fy <= deep || this.descentFails >= DESCENT_FAILS) return false;
    if (!this.descentDir) {
      const yaw = this.bot.entity.yaw, ahead = ([dx, dz]: [number, number]) => -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
      this.descentDir = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>).sort((a, b) => ahead(b) - ahead(a))[0]!;
    }
    const [dx, dz] = this.descentDir, from = this.bot.entity.position.floored();
    const step = Math.min(DESCENT_STEP, fy - deep);
    const target = new Vec3(from.x + dx * step + 0.5, fy - step, from.z + dz * step + 0.5);
    const token = ctl.token;
    let stop = 'descended';
    try { await this.travel(() => target, 1.5, () => token.cancelled || this.token !== token); } catch (err) { stop = (err as Error).message.split(':')[0] ?? 'failed'; }
    this.check(ctl);
    const down = fy - Math.floor(this.bot.entity.position.y + 0.2);
    if (down <= 0) { this.descentFails++; const [a, b] = this.descentDir; this.descentDir = [-b, a]; } else this.descentFails = 0;
    this.onWork?.({ kind: 'explore', from: [from.x, from.y, from.z], dir: [dx, dz], dug: Math.max(0, down), found: Boolean(this.visible(want, 1)[0]), stop: `descend:${stop}` });
    return true;
  }

  private logExplore(from: Vec3, dir: [number, number], dug: number, stop: string): void {
    this.onWork?.({ kind: 'explore', from: [from.x, from.y, from.z], dir, dug, found: stop === 'found', stop });
  }

  /** mobs spawn from dusk (12500) to dawn (23500): a player mining then closes the way in behind */
  private night(): boolean { const t = this.bot.time?.timeOfDay ?? 0; return t >= 12500 && t < 23500; }

  /**
   * At night, block the tunnel behind us once, as a player does before mining on: every open cell
   * of the column we just left that touches the one we stand in (two on a level step, the stair's two
   * on a step down), so nothing can walk in after us. Mission 8's seeds 14 and 16 mined all night up
   * an open staircase (enclosed 0% of the night). The way out at dawn is a block or two to mine.
   */
  private async sealBehind(ctl: SkillCtl, prev: Vec3, cur: Vec3): Promise<void> {
    // our own open column (feet, head, a stair's third cell), not the sky above a shallow mound
    const cells: Vec3[] = [];
    for (let y = cur.y; y <= cur.y + 2 && this.passable(new Vec3(cur.x, y, cur.z)); y++) {
      const back = new Vec3(prev.x, y, prev.z);
      if (this.passable(back)) cells.push(back);
    }
    if (!cells.length) return;
    await sealCells(this.bot, cells, (p) => this.aim(ctl, p), this.onWork, () => this.check(ctl));
    if (cells.every((c) => !this.passable(c))) this.sealedBehind = true; // else try again a step on
  }

  private async plug(ctl: SkillCtl, cells: Vec3[]): Promise<void> {
    await sealCells(this.bot, cells, (p) => this.aim(ctl, p), this.onWork, () => this.check(ctl));
  }

  /** Dig out one tunnel cell (falling gravel refills it, so dig until it stays open). */
  private digCell(ctl: SkillCtl, p: Vec3): Promise<'dug' | 'open' | 'blocked'> {
    return digOpen(this.bot, p, (q) => this.aim(ctl, q), this.onWork, () => this.check(ctl));
  }

  private passable(p: Vec3): boolean { const b = this.bot.blockAt(p); return Boolean(b) && b!.boundingBox === 'empty' && !FLUID.test(b!.name); }
  private solid(p: Vec3): boolean { const b = this.bot.blockAt(p); return Boolean(b) && b!.boundingBox === 'block'; }
  /** an opened cell shows its neighbours: any lava or water among them stops the tunnel */
  private nearFluid(p: Vec3): boolean { return fluidBeside(this.bot, p) !== null; }

  // ---- helpers --------------------------------------------------------------------------------

  private syncInventory(): Promise<void> { return syncInventory(this.bot); }

  /**
   * Nothing it needs in sight (no tree from a bare hill, a desert): go and look, as a player does: what it can
   * see farther off first, else a hop straight on in one heading, a quarter turn when the way is blocked (sea,
   * cliff). false: hops used up (it says it found none).
   */
  private async scout(ctl: SkillCtl, blocks: string[], item: string): Promise<boolean> {
    if (!blocks.length || this.scouted >= SCOUT_HOPS) return false;
    this.scouted++;
    const from = this.bot.entity.position.clone();
    // what it can see farther off and walk to (not under water: a lake bed's stone is no use)
    const far = this.visible(blocks, 8, SCOUT_SEE).find((b) => !this.nearFluid(b.position.offset(0, 1, 0)) && !/water/.test(this.bot.blockAt(b.position.offset(0, 1, 0))?.name ?? ''));
    this.heading ??= Math.floor(Math.random() * 8) * Math.PI / 4;
    const to = far ? far.position.offset(0.5, 0, 0.5) : from.offset(Math.cos(this.heading) * SCOUT_HOP, 0, Math.sin(this.heading) * SCOUT_HOP);
    const arrived = await this.walk(ctl, to, far ? 3 : 4, !far, 900);
    const moved = this.bot.entity.position.distanceTo(from);
    if (!far && !arrived && moved < SCOUT_HOP / 2) this.heading += Math.PI / 2;
    const r = (v: Vec3): [number, number, number] => [Math.round(v.x), Math.round(v.y), Math.round(v.z)];
    this.onWork?.({ kind: 'scout', item, from: r(from), to: r(to), arrived, found: Boolean(far) });
    return true;
  }

  /** Walk back to the nearest ore of these kinds it remembers seeing (within 96 blocks, at most 3 a run); false: none left to try. */
  /**
   * God mode: ask the world mod for the nearest of these blocks and go there: walk to one with an
   * open face (a cave wall, a hillside, the next tree), or dig to a buried one when that is much
   * nearer. true: it went for one (got there or not); false: no mod, nothing known, or nothing left to try.
   */
  private async goToKnown(ctl: SkillCtl, blocks: string[], item: string): Promise<boolean> {
    const god = godFor(this.bot);
    if (!god || !blocks.length || this.godTried.size >= GOD_TRIES) return false;
    const eye = this.eye(), feet = Math.floor(this.bot.entity.position.y);
    const at = { x: eye.x, y: eye.y, z: eye.z }, dim = dimOf(this.bot);
    const t0 = Date.now();
    const fresh = (f: FoundBlock) => !this.godTried.has(f.pos.join(',')) && !this.skip.has(new Vec3(...f.pos).toString())
      && !this.godFailed.some((q) => q.distanceTo(new Vec3(...f.pos)) <= GOD_NEAR_FAILED);
    // a block far above or below costs more than one at our level (a cliff below is not a short walk)
    const score = (f: FoundBlock) => f.dist + 1.5 * Math.abs(f.pos[1] - feet);
    let open: FoundBlock | undefined, any: FoundBlock | undefined;
    try {
      // open faces near our own level first (thousands of cave walls far below would crowd them out), then anywhere; and the nearest at all
      const [level, anyOpen, buried] = await Promise.all([
        god.find({ blocks, at, r: GOD_RANGE, max: 24, exposed: true, ymin: feet - GOD_LEVEL_BAND, ymax: feet + GOD_LEVEL_BAND, dim }),
        god.find({ blocks, at, r: GOD_RANGE, max: 24, exposed: true, dim }),
        god.find({ blocks, at, r: GOD_RANGE, max: 12, dim }),
      ]);
      open = [...level.found, ...anyOpen.found].filter(fresh).sort((a, b) => score(a) - score(b))[0];
      any = buried.found.find(fresh);
    } catch { return false; }
    this.check(ctl);
    // walking to an open one beats digging to a buried one unless the buried one is much nearer
    const pick = open && (!any || (any.dist > GOD_DIG_NEAR && (score(open) <= GOD_OPEN_FIRST || score(open) <= any.dist * 3))) ? open : any;
    if (!pick) return false;
    this.godTried.add(pick.pos.join(','));
    const target = new Vec3(pick.pos[0] + 0.5, pick.pos[1] + 0.5, pick.pos[2] + 0.5);
    const how: 'walk' | 'dig' = pick.exposed ? 'walk' : 'dig';
    let arrived = false;
    await this.pack(ctl, target);
    // stand near an open one, then the usual sight-based mining takes over; one it can't walk to, or a buried one,
    // it digs to straight, as a player digs to ore it knows is there; where that stops (a cave, water), travel's planner
    if (pick.exposed) arrived = await this.walk(ctl, target, 3, false, Math.min(2400, 200 + Math.round(pick.dist * 15)));
    if (!arrived) arrived = await this.stairTo(ctl, target);
    if (!arrived && this.travel) arrived = await this.dig(ctl, target);
    if (!arrived) this.godFailed.push(target.floored());
    this.onWork?.({ kind: 'known', item, block: pick.block, pos: pick.pos, dist: Math.round(pick.dist), exposed: pick.exposed, how, arrived, ms: Date.now() - t0 });
    // true even when it didn't get there: the caller looks again, and the next known one is tried (up to GOD_TRIES)
    return true;
  }

  /**
   * Dig our way to within reach of a block (travel's digging planner) in legs of at most DIG_LEG
   * blocks along each axis, replanning from each stop: one plan to ore 15 blocks down timed out in
   * the planner's 3 s (god:chat, 2026-11-30). true: we're there; false: two legs in a row gained nothing.
   */
  private async dig(ctl: SkillCtl, target: Vec3): Promise<boolean> {
    const token = ctl.token, stopped = () => token.cancelled || this.token !== token;
    let stuck = 0;
    for (let leg = 0; leg < DIG_LEGS && stuck < 2; leg++) {
      const before = this.eye().distanceTo(target);
      if (before <= REACH) break;
      const me = this.bot.entity.position, clamp = (v: number) => Math.max(-DIG_LEG, Math.min(DIG_LEG, v));
      const d = target.minus(me), last = Math.abs(d.x) <= DIG_LEG && Math.abs(d.y) <= DIG_LEG && Math.abs(d.z) <= DIG_LEG;
      const to = last ? target : new Vec3(Math.floor(me.x + clamp(d.x)) + 0.5, Math.floor(me.y + clamp(d.y)), Math.floor(me.z + clamp(d.z)) + 0.5);
      try { await this.travel!(() => to, last ? REACH - 0.3 : 1.5, stopped); } catch { /* blocked: judged by distance */ }
      this.check(ctl);
      stuck = this.eye().distanceTo(target) < before - 1 ? 0 : stuck + 1;
    }
    return this.eye().distanceTo(target) <= REACH;
  }

  /**
   * Dig straight toward a known block, as a player digs to ore it knows is there: a 1x2 tunnel, a step
   * down a level while its feet are above the block, each step the way that ends nearest it, no route
   * search (the digging planner timed out at 3 s on blocks 15-35 away, natural seeds 2026-11-30). Stops,
   * false, at fluid (plugged), a drop it can't step into (a cave: travel takes over), a block it may not
   * break, or after STAIR_MAX steps. true: the block is in reach with a face open (or mined on the way).
   */
  private async stairTo(ctl: SkillCtl, target: Vec3): Promise<boolean> {
    const cell = target.floored(), kind = this.bot.blockAt(cell)?.name;
    const there = () => this.bot.blockAt(cell)?.name !== kind || (this.eye().distanceTo(target) <= REACH && this.exposed(cell) && lineOfSight(this.bot, this.eye(), cell));
    const me = this.bot.entity.position;
    let cur = new Vec3(Math.floor(me.x), Math.floor(me.y + 0.2), Math.floor(me.z));
    const been = new Set([cur.toString()]);
    let dug = 0, stop: string = 'steps', best = Infinity, since = 0, refused = false;
    // a block above it is walked or climbed to, not tunnelled toward (it dug 177 blocks into a hill toward a tree, seed -797082077454604)
    if (cell.y > cur.y + 2) stop = 'above';
    for (let k = 0; k < STAIR_MAX && stop !== 'above'; k++) {
      if (there()) { stop = 'there'; break; }
      const d = this.eye().distanceTo(target);
      if (d < best - 0.5) { best = d; since = 0; } else if (++since > STAIR_STALL) { stop = 'no_closer'; break; }
      const options = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>).map(([dx, dz]) => {
        const n = cur.offset(dx, 0, dz);
        const down = cur.y > cell.y && this.solid(n.offset(0, -2, 0));
        const to = down ? n.offset(0, -1, 0) : n;
        return { to, cells: down ? [n.offset(0, 1, 0), n, to] : [n.offset(0, 1, 0), n], d: to.offset(0.5, 1.6, 0.5).distanceTo(target) };
      }).filter((o) => !been.has(o.to.toString()) && this.solid(o.to.offset(0, -1, 0)))
        .sort((a, b) => a.d - b.d);
      const step = options[0];
      if (!step) { stop = refused ? 'not_natural' : 'drop'; break; }
      // the block itself is left for the usual mining (it picks up what drops); the cells beside it open a face
      const cells = step.cells.filter((c) => !c.equals(cell));
      let blocked = false;
      for (const c of cells) {
        const r = await this.digCell(ctl, c);
        if (r === 'blocked') { blocked = true; break; }
        if (r === 'dug') dug++;
      }
      if (blocked) { been.add(step.to.toString()); refused = true; continue; }
      if (cells.length < step.cells.length) { stop = there() ? 'there' : 'beside'; break; }
      if (cells.some((c) => this.nearFluid(c))) { await this.plug(ctl, cells); stop = 'fluid'; break; }
      if (!(await this.walk(ctl, step.to.offset(0.5, 0, 0.5), 0.45, false, 100))) { stop = 'cant_step'; break; }
      cur = step.to; been.add(cur.toString());
    }
    const ok = stop === 'there';
    this.onWork?.({ kind: 'explore', from: [cur.x, cur.y, cur.z], dir: [0, 0], dug, found: ok, stop: `stair:${stop}` });
    return ok;
  }

  private async revisit(ctl: SkillCtl, ores: string[]): Promise<boolean> {
    const memory = (this.bot as Bot & { memory?: WorldMemory }).memory;
    if (!memory || this.revisited.size >= 3) return false;
    const dim = String(this.bot.game?.dimension ?? 'overworld').replace('minecraft:', '');
    const here = this.bot.entity.position;
    const s = ores.flatMap((o) => memory.recall(o, here, dim, 4)).filter((x) => ores.includes(x.block) && x.dist <= 96 && !this.revisited.has(x.pos.join())).sort((a, b) => a.dist - b.dist)[0];
    if (!s) return false;
    this.revisited.add(s.pos.join());
    const arrived = await this.walk(ctl, new Vec3(...s.pos), 3, false, 1600);
    memory.update(this.bot, true);
    this.onWork?.({ kind: 'revisit', block: s.block, pos: s.pos, seen: memory.ago(s.last), arrived });
    return true;
  }

  /** Walk until locomotion arrives (true), fails (false) or `maxTicks` pass. */
  private async walk(ctl: SkillCtl, to: Vec3, range: number, xz: boolean, maxTicks = 600): Promise<boolean> {
    const ok = await walkTo(this.bot, this.loco, to, { range, xz, maxTicks, cancelled: () => ctl.token.cancelled });
    this.check(ctl);
    return ok;
  }

  /** Turn the camera (through locomotion's spring) onto a point; up to ~1 s. */
  private async aim(ctl: SkillCtl, p: Vec3): Promise<void> {
    await aimAt(this.bot, this.loco, p, () => ctl.token.cancelled);
    this.check(ctl);
  }

  private equipFor(block: Block, tool: string | null): Promise<void> { return equipFor(this.bot, block, tool); }
}

/**
 * Dig one cell open (a tunnel's): only natural blocks (`TUNNEL`), never someone's build; falling
 * gravel refills it, so dig until it stays open. `check` throws to stop (a cancelled skill).
 */
export async function digOpen(bot: Bot, p: Vec3, aim: (p: Vec3) => Promise<void>, onWork?: (w: WorkLog) => void, check?: () => void): Promise<'dug' | 'open' | 'blocked'> {
  let dug = false;
  for (let i = 0; i < 6; i++) {
    const b = bot.blockAt(p);
    if (!b) return 'blocked';
    if (b.boundingBox === 'empty' && !FLUID.test(b.name)) return dug ? 'dug' : 'open';
    if (!TUNNEL.test(b.name)) return 'blocked';
    let why = builtReason(bot, p);
    if (!why) {
      await equipFor(bot, b, null);
      await aim(p.offset(0.5, 0.5, 0.5));
      if (bot.blockAt(p)?.stateId !== b.stateId) continue;
      // A player may have built here while we equipped the tool or turned.
      why = builtReason(bot, p);
    }
    if (why) { onWork?.({ kind: 'spared', block: b.name, pos: [p.x, p.y, p.z], why }); return 'blocked'; }
    check?.();
    const t0 = Date.now();
    await bot.dig(b, 'ignore');
    check?.();
    onWork?.({ kind: 'mined', block: b.name, pos: [p.x, p.y, p.z], tool: bot.heldItem?.name ?? null, ms: Date.now() - t0 });
    dug = true;
    await bot.waitForTicks(4); // let gravel fall
  }
  return 'blocked';
}

/** The water or lava beside a cell (an opened tunnel cell shows its neighbours), or null; `skip`: cells not to count (where we stand). */
export function fluidBeside(bot: Bot, p: Vec3, skip: Vec3[] = []): string | null {
  for (const [dx, dy, dz] of FACES) {
    const q = p.offset(dx, dy, dz);
    if (skip.some((c) => c.equals(q))) continue;
    const n = bot.blockAt(q)?.name ?? ''; if (FLUID.test(n)) return n;
  }
  return null;
}

/**
 * Seal cells just opened beside water or lava, the way a player does, before it pours in: an
 * aquifer flooding a tunnel drowned A8 Dragon Run seeds 1 and (its own staircase) mission 7's seed 2.
 * Top cell first (the flow comes in from above or the side); each against any solid neighbour, with
 * what mining leaves us. Returns how many it placed.
 */
export async function sealCells(bot: Bot, cells: Vec3[], aim: (p: Vec3) => Promise<void>, onWork?: (w: WorkLog) => void, check?: () => void): Promise<number> {
  let placed = 0;
  for (const cell of [...cells].sort((a, b) => b.y - a.y)) {
    const it = bot.inventory.items().filter((i) => PLUG.test(i.name)).sort((a, b) => b.count - a.count)[0];
    if (!it) break;
    if (bot.blockAt(cell)?.boundingBox !== 'empty') continue;
    const ref = FACES.map(([dx, dy, dz]) => ({ block: bot.blockAt(cell.offset(dx, dy, dz)), face: new Vec3(-dx, -dy, -dz) })).find((r) => r.block?.boundingBox === 'block');
    if (!ref) continue;
    try {
      await bot.equip(it, 'hand');
      await aim(cell.offset(0.5, 0.5, 0.5));
      await (bot as unknown as { _placeBlockWithOptions(b: Block, f: Vec3, o: object): Promise<void> })._placeBlockWithOptions(ref.block!, ref.face, { forceLook: 'ignore', swingArm: 'right' });
      onWork?.({ kind: 'placed', block: it.name, pos: [cell.x, cell.y, cell.z] });
      placed++;
    } catch { /* refused: the reflexes still have breath */ }
    check?.();
  }
  return placed;
}

/** Hold the fastest tool we carry for this block (a required harvest tool if it needs one); `tool` insists on one. */
export async function equipFor(bot: Bot, block: Block, tool: string | null = null): Promise<void> {
  const e = bot.entity as unknown as { isInWater?: boolean; onGround: boolean };
  const time = (type: number | null) => block.digTime(type, false, Boolean(e.isInWater), !e.onGround, [], []);
  let best = bot.heldItem, bestT = time(best?.type ?? null);
  if (tool && best?.name !== tool) { best = null; bestT = Infinity; }
  for (const it of bot.inventory.items()) {
    if (tool && it.name !== tool && !acquirerFor(bot).toolsFor(block.name).includes(it.name)) continue;
    const t = time(it.type);
    if (t < bestT) { best = it; bestT = t; }
  }
  if (best && best !== bot.heldItem) await bot.equip(best, 'hand');
}

export function inventory(bot: Bot): Record<string, number> {
  const inv: Record<string, number> = {};
  for (const it of bot.inventory?.items() ?? []) inv[it.name] = (inv[it.name] ?? 0) + it.count;
  return inv;
}

function describeStep(s: Step): string {
  return s.kind === 'mine' ? `mine ${s.count} ${s.item}` : s.kind === 'craft' ? `craft ${s.item} x${s.times}` : s.kind === 'smelt' ? `smelt ${s.times} ${s.input}` : `place ${s.block}`;
}

/**
 * Can we see block `p` from `eye`? Walks the voxels along rays to the block centre and to its open
 * faces (Amanatides & Woo); any full, non-see-through block before the target blocks a ray.
 */
export function lineOfSight(bot: Bot, eye: Vec3, p: Vec3): boolean {
  if (rayClear(bot, eye, p, p.offset(0.5, 0.5, 0.5))) return true;
  // a ray to the centre can graze a neighbour; a player sees the block if any open face shows, even
  // a sliver of it (the tops of a row of blocks seen along the row: each hides the next one's centre)
  for (const [dx, dy, dz] of FACES) {
    const n = bot.blockAt(p.offset(dx, dy, dz));
    if (n && n.boundingBox === 'block' && !n.transparent) continue;
    const face = p.offset(0.5 + dx * 0.49, 0.5 + dy * 0.49, 0.5 + dz * 0.49);
    if ((face.x - eye.x) * dx + (face.y - eye.y) * dy + (face.z - eye.z) * dz >= 0) continue; // faces away from us
    for (const [u, v] of FACE_POINTS) {
      // u and v run along the face's two other axes
      const at = dx ? face.offset(0, u, v) : dy ? face.offset(u, 0, v) : face.offset(u, v, 0);
      if (rayClear(bot, eye, p, at)) return true;
    }
  }
  return false;
}

const FACES: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** where on a face a ray is tried: its centre, then near its four corners */
const FACE_POINTS: Array<[number, number]> = [[0, 0], [0.4, 0.4], [0.4, -0.4], [-0.4, 0.4], [-0.4, -0.4]];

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
    if (b && b.boundingBox === 'block' && !b.transparent && hitsShape(b.shapes, x, y, z, eye, dir, len)) return false;
  }
  return false;
}

/** does the ray cross the block's actual shape (a chest is 0.875 high: you see over its top) */
function hitsShape(shapes: number[][] | undefined, x: number, y: number, z: number, o: Vec3, dir: Vec3, len: number): boolean {
  if (!shapes?.length) return true;
  const org = [o.x, o.y, o.z], d = [dir.x, dir.y, dir.z], c = [x, y, z];
  return shapes.some((s) => {
    let t0 = 0, t1 = len;
    for (let k = 0; k < 3; k++) {
      const lo = c[k]! + s[k]!, hi = c[k]! + s[k + 3]!;
      if (Math.abs(d[k]!) < 1e-9) { if (org[k]! < lo || org[k]! > hi) return false; continue; }
      let a = (lo - org[k]!) / d[k]!, b = (hi - org[k]!) / d[k]!;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
      if (t0 > t1) return false;
    }
    return true;
  });
}
