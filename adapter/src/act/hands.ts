/**
 * The live-bot side of programs: each primitive as a player would do it, each condition from what
 * the agent perceives. Every primitive checks legitimacy at run time, when the world is known:
 * blocks must be within reach (4.5 blocks from the eyes, vanilla's block interaction range) and in
 * sight, entities within reach (3 blocks) and perceived, no block is read out of sight (no x-ray),
 * nothing is placed inside our own body, chat goes through the sanitizer at a limited rate.
 * Movement keys and the camera go through locomotion (`drive`, `lookAt`, `goTo`), which keeps its
 * fall guard and the breath reflex underneath.
 *
 * Deliberate limit (reversible): `attack` refuses players for now; PvP comes with the rival role
 * (A8/B11). Everything else a survival player may do, it may do.
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { countOf, FAMILIES } from '../tasks/acquire.ts';
import { equipFor, fluidBeside, GatherSkill, inventory, lineOfSight, sealCells } from '../tasks/gather.ts';
import type { SkillCtl } from '../tasks/arbiter.ts';
import { CombatSkill, type CombatMover } from '../tasks/combat.ts';
import { DEG, pitchTo, yawTo } from '../locomotion/motion.ts';
import { aimAt, blocksWithin, EYE, eyeOf, floorDrop, stepOffSpot, syncInventory, walkTo, watchServerBlock, type WorkMover } from './body.ts';
import { rememberContents } from './perceive.ts';
import { ProgramFailure, type ProgramEnv } from './interpreter.ts';
import type { EventSpec, Frame, Pred, Prim, Target } from './program.ts';
import type { WorkLog } from '../tasks/gather.ts';
import { builtReason } from './built.ts';
import { travelByWork } from './travel.ts';

export const BLOCK_REACH = 4.5;
export const ENTITY_REACH = 3;
/** what goes in a furnace's fuel slot when deposited (logs are smelted into charcoal, so they are input) */
const FUEL = /^(coal|charcoal|coal_block|blaze_rod|lava_bucket|\w+_planks|stick|dried_kelp_block|bamboo)$/;
/** fuels in the order a player burns them, with how many items one cooks (no tools or logs a player would keep, unless nothing else) */
const BURNS: Array<[RegExp, number]> = [[/^(coal|charcoal)$/, 8], [/^coal_block$/, 80], [/^blaze_rod$/, 12], [/^dried_kelp_block$/, 20], [/_planks$/, 1.5], [/^stick$/, 0.5], [/(_log|_stem)$/, 1.5]];
/** whether `item` burns as fuel (`fuel` would use it) */
export const isFuel = (item: string) => BURNS.some(([re]) => re.test(item));
/** items that become an entity when used on a block (place puts them down by use) */
const ENTITY_ITEM = /^(\w*minecart|\w+_boat|\w+_raft|armor_stand|end_crystal|\w+_spawn_egg)$/;
/**
 * The pitch (radians, up positive) at which a cast bobber comes down `dist` blocks away (flat),
 * `drop` blocks below the eye: vanilla's hook leaves at about 1.1 blocks a tick, then each tick
 * moves, keeps 92% of its speed and falls 0.03.
 */
export function castPitch(dist: number, drop: number): number {
  let best = 0, err = Infinity;
  for (let deg = -60; deg <= 30; deg += 1) {
    const a = (deg * Math.PI) / 180;
    let x = 0, y = 0, vx = 1.1 * Math.cos(a), vy = 1.1 * Math.sin(a);
    for (let t = 0; t < 100; t++) {
      x += vx; y += vy; vx *= 0.92; vy = vy * 0.92 - 0.03;
      if (y <= -drop && vy < 0) break;
    }
    if (Math.abs(x - dist) < err) { err = Math.abs(x - dist); best = a; }
  }
  return best;
}
/**
 * What leaves the hand when an item is shot or thrown (vanilla, per tick: move, keep `drag` of the
 * speed, fall `gravity`); `up`: degrees above the look it leaves at (potions and bottles are lobbed).
 * Firework rockets and wind charges fly straight, so they aim straight.
 */
const FLIGHT: Array<[RegExp, { speed: number; gravity: number; up?: number }]> = [
  [/^bow$/, { speed: 3, gravity: 0.05 }], [/^crossbow$/, { speed: 3.15, gravity: 0.05 }], [/^trident$/, { speed: 2.5, gravity: 0.05 }],
  [/^(snowball|egg|ender_pearl|blue_egg|brown_egg)$/, { speed: 1.5, gravity: 0.03 }],
  [/^(splash|lingering)_potion$/, { speed: 0.5, gravity: 0.05, up: 20 }], [/^experience_bottle$/, { speed: 0.7, gravity: 0.07, up: 20 }],
];
/**
 * The look pitch (radians, up positive) whose arc passes `rise` blocks above the eye at `dist`
 * blocks away (flat): the low arc, as a player aims a little over a far target. null: out of reach.
 */
export function launchPitch(dist: number, rise: number, f: { speed: number; gravity: number; up?: number }): number | null {
  let best: number | null = null, err = 0.3;
  for (let deg = -60; deg <= 75; deg += 0.5) {
    const a = ((deg + (f.up ?? 0)) * Math.PI) / 180;
    let x = 0, y = 0, vx = f.speed * Math.cos(a), vy = f.speed * Math.sin(a);
    for (let t = 0; t < 200 && x < dist; t++) {
      const px = x, py = y;
      x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - f.gravity;
      if (x >= dist) { const h = py + ((y - py) * (dist - px)) / (x - px); if (Math.abs(h - rise) < err) { err = Math.abs(h - rise); best = (deg * Math.PI) / 180; } }
    }
    if (best !== null && err < 0.05) break; // the lowest arc that is close enough
  }
  return best;
}
/** vanilla opens the wings on a jump press in the air and tells the server, which answers with the
 * flying flag (mineflayer's elytraFly names the action start_elytra_flying; 1.21.11 calls it start_fall_flying) */
function openWings(bot: Bot): void {
  (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('entity_action', { entityId: bot.entity.id, actionId: 'start_fall_flying', jumpBoost: 0 });
}
const SEE_RANGE = 48;
const SAY_GAP_TICKS = 20;
const MAX_SAYS = 5;
/** a window that hasn't opened in this long won't (the server ignored the click) */
const OPEN_MS = 4000;

/** locomotion as programs use it: the gather mover plus raw keys and following an entity */
export interface ProgramMover extends WorkMover {
  approach(entity: Entity, opts?: { distance?: number }): void;
  drive?(keys: Partial<Record<'forward' | 'back' | 'left' | 'right' | 'jump' | 'sneak' | 'sprint', boolean>> | null, opts?: { mayFall?: boolean }): void;
}

type Window = Awaited<ReturnType<Bot['openContainer']>>;
type Furnace = Awaited<ReturnType<Bot['openFurnace']>>;
/** a workstation's window (anvil, enchanting table, brewing stand, smithing table, grindstone, stonecutter, loom...) */
type Station = Awaited<ReturnType<Bot['openBlock']>>;
/** blocks whose window `open` opens: storage, the furnaces, and the workstations */
const WINDOWED = /chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|crafter|anvil|enchanting_table|brewing_stand|smithing_table|grindstone|stonecutter|loom|cartography_table|crafting_table|beacon|lectern/;
const STATION = /anvil|enchanting_table|brewing_stand|smithing_table|grindstone|stonecutter|loom|cartography_table|crafting_table|beacon|lectern|crafter/;
/** entities with an inventory a player opens by right-clicking (donkeys and llamas open with sneak, not modelled) */
const ENTITY_CONTAINER = /^(chest|hopper)_minecart$|_chest_(boat|raft)$/;
/** mounts the rider's client moves (a minecart is moved by the server: steer it with `moveVehicle`) */
const LAND_MOUNT = /^(horse|donkey|mule|skeleton_horse|zombie_horse|camel|pig|strider)$/;
const requireCjs = createRequire(import.meta.url);
const { Physics, PlayerState } = requireCjs('prismarine-physics') as {
  Physics: (reg: unknown, world: unknown) => { playerHalfWidth: number; playerHeight: number; stepHeight: number; movementSpeedAttribute: string; simulatePlayer(s: unknown, w: unknown): void };
  PlayerState: new (bot: Bot, control: object) => { pos: Vec3; vel: Vec3; onGround: boolean; yaw: number; pitch: number; control: object; attributes: unknown; isInWater: boolean; isInLava: boolean; jumpTicks: number; jumpQueued: boolean };
};
const CLICK: Record<string, [number, number]> = { left: [0, 0], right: [1, 0], shift: [0, 1], drop: [0, 4] };

/** the entity we ride (mineflayer tracks it on the bot, untyped) */
const vehicleOf = (bot: Bot): Entity | null => (bot as unknown as { vehicle?: Entity | null }).vehicle ?? null;

const fail = (reason: string): never => { throw new ProgramFailure(reason); };
const AIR = /^(air|cave_air|void_air)$/;
/** how close a deliberate look or turn step gets before the next step (radians: about 0.6 and 1.1 degrees; the pitch spring is slow, an 85-degree look down takes ~25 ticks to get there) */
const FINE = { yaw: 0.01, pitch: 0.02 };
/** close enough to click or let go at, within a frame (about 3 degrees): a critical's swing can't wait long */
const SETTLE = { yaw: 0.05, pitch: 0.05 };
/** mineflayer's face numbers (0 down, 1 up, 2 north, 3 south, 4 west, 5 east) as offsets */
const FACES = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)];
/** the unit vector the camera points along at Minecraft's angles in degrees (yaw 0 south, 90 west; pitch 90 down) */
function facing(yawDeg: number, pitchDeg: number): Vec3 {
  const yaw = Math.PI - yawDeg * DEG, pitch = -pitchDeg * DEG; // -> mineflayer radians
  return new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}

/** what an open window's own slots hold ("stonecutter: 0 stone_bricks x4, 1 stone_brick_stairs x4"), for a failure the replan reads */
type SlotView = { slots: Array<{ name: string; count: number } | null>; inventoryStart?: number };
/** a window's own slots, "0 beef x2, 2 cooked_beef x3" (or "empty") */
const slotsText = (w: SlotView) => { const held: string[] = []; for (let i = 0; i < (w.inventoryStart ?? 0); i++) { const s = w.slots[i]; if (s) held.push(`${i} ${s.name} x${s.count}`); } return held.join(', ') || 'empty'; };
/** containers that keep what is put in them when shut (a workstation gives it back) */
const KEEPS = /chest|barrel|shulker|furnace|smoker|brewing|hopper|dispenser|dropper|crafter|minecart|boat|raft/;
function windowContents(w: SlotView, name: string | null): string {
  if (!w.inventoryStart) return 'nothing is open';
  const held = slotsText(w);
  return `${name ?? 'the window'}: ${held}${KEEPS.test(name ?? '') || held === 'empty' ? '' : ' (it is closed now: what you put in came back to you)'}`;
}

/** the block an item places when its name differs (crops, wire, string) */
const PLACES: Record<string, string> = { wheat_seeds: 'wheat', beetroot_seeds: 'beetroots', carrot: 'carrots', potato: 'potatoes', melon_seeds: 'melon_stem', pumpkin_seeds: 'pumpkin_stem', torchflower_seeds: 'torchflower_crop', pitcher_pod: 'pitcher_crop', redstone: 'redstone_wire', string: 'tripwire', sweet_berries: 'sweet_berry_bush', glow_berries: 'cave_vines', cocoa_beans: 'cocoa' };
/** what a placed block replaces (anything else in the cell has to be broken first) */
const REPLACEABLE = /^(air|cave_air|water|lava|short_grass|tall_grass|fern|large_fern|snow|vine|dead_bush|seagrass|tall_seagrass)$/;
/** what is planted on a soil block (in the cell above it), and that soil */
const PLANTED = /(_seeds|^carrot|^potato|_sapling|^pitcher_pod|^nether_wart|_propagule|^sweet_berries)$/, SOIL = /^(farmland|dirt|grass_block|podzol|coarse_dirt|rooted_dirt|moss_block|mud|muddy_mangrove_roots|soul_sand)$/;
/** blocks worth walling in with (not ores, workstations or blocks that fall); enclose uses the one we carry most of */
const BUILDING = /^(cobblestone|cobbled_deepslate|dirt|coarse_dirt|stone|deepslate|netherrack|andesite|diorite|granite|tuff|blackstone|sandstone|red_sandstone|stone_bricks|bricks|mud_bricks|end_stone|terracotta|\w+_planks|\w+_log|\w+_wool)$/;
/** whether the block an item places has a collision box (vanilla refuses only those inside a player: seeds, saplings, torches and rails go anywhere) */
const placesSolid = (bot: Bot, item: string) => { const b = bot.registry.blocksByName[PLACES[item] ?? item]; return !b || b.boundingBox !== 'empty'; };

/**
 * Why a craft can't be made, for the model's replan and lessons: what the closest recipe still
 * needs, and what of the same kind it holds instead ("oak_planks needs 1 oak_log; you have
 * birch_log x4"), so it can craft the variant it can make or fetch the rest.
 */
export function shortfall(bot: Bot, id: number, item: string): string {
  const held = inventory(bot);
  type Delta = Array<{ id: number; count: number }>;
  const needs = (bot.recipesAll(id, null, true) as Array<{ delta: Delta }>).map((r) => r.delta.filter((d) => d.count < 0).map((d) => {
    const name = bot.registry.items[d.id]?.name ?? String(d.id);
    return { name, short: -d.count - (held[name] ?? 0) };
  }).filter((d) => d.short > 0));
  const best = needs.sort((a, b) => a.reduce((n, d) => n + d.short, 0) - b.reduce((n, d) => n + d.short, 0))[0];
  if (!best?.length) return `${item} (no recipe found for what you hold)`;
  const kin = new Set(best.flatMap((d) => Object.keys(held).filter((h) => h !== d.name && h.endsWith(`_${d.name.split('_').at(-1)}`)).map((h) => `${h} x${held[h]}`)));
  return `${item} needs ${best.map((d) => `${d.short} ${d.name}`).join(', ')}${kin.size ? `; you have ${[...kin].join(', ')}` : ''}`;
}

/**
 * How long a walk may take before it counts as stuck: 10 s plus 1.5 s a block (walking is ~0.25 s
 * a block, so detours fit), at most 2 min. A 2-block goto once neither arrived nor failed and held
 * its program for 86 s (no-skill set 3, 2026-11-27).
 */
const walkTicks = (bot: Bot, to: Vec3): number => Math.min(2400, Math.round(200 + 30 * to.distanceTo(bot.entity.position)));

/** does an item name belong to a requested item or family (`log`, `planks`)? */
/** `item` names this item: itself, a family ("log"), or `*` (everything: "take everything from the chest") */
export function matches(name: string, item: string): boolean {
  return name === item || item === EVERYTHING || Boolean(FAMILIES[item]?.(name));
}

export const EVERYTHING = '*';

export class BotHands implements ProgramEnv {
  private window: Window | Furnace | Station | null = null;
  /** the block whose window is open */
  private opened: string | null = null;
  /** where the block whose window is open stands (null for an entity's, a minecart's) */
  private openedAt: Vec3 | null = null;
  /** chat lines a running program is waiting for (`wait_for` chat) */
  private readonly chatWaits = new Set<(user: string, msg: string) => boolean>();
  private ticks = 0;
  private says = 0;
  private lastSay = -SAY_GAP_TICKS;
  private using = false;
  private gather: GatherSkill | null = null;
  private combat: CombatSkill | null = null;
  /** resolved at the next tick */
  private waiters: Array<() => void> = [];
  /** our feet's height at the last two physics ticks (`falling`: the last move went down) */
  private ys: [number, number] = [0, 0];
  private onTick = () => { this.ticks++; this.ys = [this.ys[1], this.bot.entity.position.y]; const w = this.waiters; this.waiters = []; for (const f of w) f(); };
  /**
   * mineflayer stops its physics tick while we ride (a boat, a minecart, a horse): the game still
   * runs at 20 Hz, so a timer keeps the program's clock going then (else every wait after a mount
   * would hang and the tick limit would never run out)
   */
  private rideClock = setInterval(() => {
    const v = vehicleOf(this.bot);
    if (!v) return;
    // in a minecart the server moves it and never sends our own position: we sit on the cart (boats and mounts set it as they steer)
    if (/minecart$/.test(v.name ?? '')) this.bot.entity.position.set(v.position.x, v.position.y + 0.4, v.position.z);
    this.onTick();
  }, 50);
  /** entities we saw die lately (a `kill` of one is already done) */
  private readonly died = new Set<number>();
  private onDied = (e: Entity) => { this.died.add(e.id); if (this.died.size > 256) this.died.delete(this.died.values().next().value!); };

  constructor(
    private bot: Bot,
    private loco: ProgramMover,
    private o: { say: (text: string) => void; isDead?: (id: number) => boolean; onWork?: (w: WorkLog) => void },
  ) {
    bot.on('physicsTick', this.onTick);
    bot.on('entityDead', this.onDied);
  }

  destroy(): void { this.release(); clearInterval(this.rideClock); this.bot.removeListener('physicsTick', this.onTick); this.bot.removeListener('entityDead', this.onDied); }

  now(): number { return this.ticks; }
  nextTick(): Promise<void> { return new Promise((r) => this.waiters.push(r)); }
  /**
   * Get within `range` of `target()` when walking can't: dig and place on the way (act/travel.ts).
   * Throws a ProgramFailure saying why when it can't (someone's build in the way, refused, no way).
   */
  travel(target: () => Vec3, range: number, stopped: () => boolean): Promise<void> {
    return travelByWork({ bot: this.bot, loco: this.loco, prim: (q, s) => this.prim(q, s, 'travel'), log: (l) => this.o.onWork?.(l) }, target, range, stopped);
  }

  /** wait `n` ticks (on the program's clock, which also runs while we ride) */
  private async ticksPass(n: number): Promise<void> { for (let i = 0; i < n; i++) await this.nextTick(); }

  release(): void {
    this.loco.drive?.(null);
    this.loco.lookAt?.(null);
    this.loco.stop();
    if (this.using) { try { this.bot.deactivateItem(); } catch { /* not using */ } this.using = false; }
    if (this.bot.targetDigBlock) try { this.bot.stopDigging(); } catch { /* not digging */ }
    if (this.gather) { this.gather.cancel(); this.gather = null; }
    if (this.combat) { this.combat.cancel(); this.combat = null; }
    // what a window click moved can be missing from our view of the inventory until it is re-sent (a smithing result)
    if (this.shut()) void syncInventory(this.bot).catch(() => {});
    this.says = 0;
  }

  // ---- conditions --------------------------------------------------------------------------

  test(p: Pred): boolean {
    const bot = this.bot;
    switch (p.test) {
      case 'has': {
        // with a window open, what a click moved shows in its player-inventory part first (mineflayer's own inventory view catches up only at close)
        const held: Record<string, number> = this.window ? {} : inventory(bot);
        for (const i of this.window?.items() ?? []) held[i.name] = (held[i.name] ?? 0) + i.count;
        return countOf(held, p.item) >= p.count;
      }
      case 'near': { const q = this.where(p.target); return q !== null && q.distanceTo(bot.entity.position) <= p.within; }
      case 'block': {
        const pos = new Vec3(...p.pos);
        if (!lineOfSight(bot, eyeOf(bot), pos)) return false; // out of sight: unknown, so not true
        const b = bot.blockAt(pos), [name, states] = p.is.split('[');
        if (!b || b.name !== name) return false;
        // states named in `is` must all match (the rest can be anything)
        const props = b.getProperties() as Record<string, unknown>;
        return !states || states.slice(0, -1).split(',').every((kv) => { const [k, v] = kv.split('='); return String(props[k!]) === v; });
      }
      case 'health_below': return (bot.health ?? 20) < p.value;
      case 'food_below': return (bot.food ?? 20) < p.value;
      case 'holding': { const h = bot.heldItem; return Boolean(h && matches(h.name, p.item)); }
      case 'night': { const t = bot.time?.timeOfDay ?? 0; return t >= 13_000 && t < 23_000; }
      case 'in_water': return Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
      case 'on_ground': return bot.entity.onGround;
      // the server counts a fall (what makes a hit critical) from the positions we send: the last move must have gone down, not only the velocity
      case 'falling': return !bot.entity.onGround && this.ys[1] < this.ys[0] - 0.01;
      case 'sees': return this.seen(p.type, p.within) !== null;
      case 'container_open': return this.window !== null;
      case 'contains': return (this.window?.containerItems() ?? []).filter((i) => matches(i.name, p.item)).reduce((n, i) => n + i.count, 0) >= p.count;
      case 'not': return !this.test(p.of);
      case 'all': return p.of.every((q) => this.test(q));
      case 'any': return p.of.some((q) => this.test(q));
    }
  }

  /** a running program is waiting for this line ("when I say go"): it is the program's cue, not a new request */
  awaitsChat(user: string, msg: string): boolean {
    for (const m of this.chatWaits) if (m(user, msg)) return true;
    return false;
  }

  onEvent(e: EventSpec, fn: () => void): () => void {
    const bot = this.bot;
    switch (e.event) {
      case 'chat': {
        const match = (user: string, msg: string) => user !== bot.username && (!e.from || user.toLowerCase() === e.from.toLowerCase()) && (!e.contains || msg.toLowerCase().includes(e.contains));
        const h = (user: string, msg: string) => { if (match(user, msg)) fn(); };
        bot.on('chat', h);
        this.chatWaits.add(match);
        return () => { bot.removeListener('chat', h); this.chatWaits.delete(match); };
      }
      case 'hurt': {
        const h = (ent: Entity) => { if (ent === bot.entity) fn(); };
        bot.on('entityHurt', h);
        return () => bot.removeListener('entityHurt', h);
      }
      case 'sees': {
        const h = () => { if (this.seen(e.type, e.within)) fn(); };
        bot.on('physicsTick', h);
        return () => bot.removeListener('physicsTick', h);
      }
    }
  }

  // ---- primitives --------------------------------------------------------------------------

  async prim(p: Prim, stopped: () => boolean, mineMode: 'program' | 'travel' = 'program'): Promise<void> {
    const bot = this.bot, loco = this.loco;
    const wait = async (n: number) => { for (let i = 0; i < n && !stopped(); i++) await this.ticksPass(1); };
    switch (p.op) {
      case 'wait': return wait(p.ticks);
      case 'look': {
        const at = () => this.aimPoint(p.at) ?? fail('target_not_seen');
        await this.aim(at, stopped, 30, FINE);
        return;
      }
      case 'turn': await this.aim(eyeOf(bot).plus(facing(p.yaw, p.pitch).scaled(8)), stopped, 30, FINE); return;
      case 'input': return this.input(p.frames, stopped);
      case 'keys': {
        if (!loco.drive) fail('unsupported');
        if (vehicleOf(bot)) {
          // in a boat or on a mount the same keys steer the vehicle
          const f = (p.keys.includes('forward') ? 1 : 0) - (p.keys.includes('back') ? 1 : 0);
          const l = (p.keys.includes('left') ? 1 : 0) - (p.keys.includes('right') ? 1 : 0);
          const boat = vehicleOf(bot)!;
          if (/_boat$|_raft$/.test(boat.name ?? '')) { await this.rowBoat(boat, f, l, p.ticks, stopped); return; }
          if (LAND_MOUNT.test(boat.name ?? '')) { await this.rideMount(boat, f, l, p.ticks, stopped); return; }
          for (let i = 0; i < p.ticks && !stopped(); i++) { bot.moveVehicle(l, f); await this.ticksPass(1); }
          bot.moveVehicle(0, 0);
          return;
        }
        loco.drive!(Object.fromEntries(p.keys.map((k) => [k, true])));
        try { await wait(p.ticks); } finally { loco.drive!(null); }
        return;
      }
      case 'goto': {
        const to = new Vec3(p.pos[0] + 0.5, p.pos[1], p.pos[2] + 0.5);
        // in a boat, goto rows there
        const boat = vehicleOf(bot);
        if (boat && /_boat$|_raft$/.test(boat.name ?? '')) {
          const ticks = Math.ceil(boat.position.distanceTo(to) * 20) + 100;
          if (!(await this.rowBoat(boat, 0, 0, ticks, stopped, { pos: to, range: Math.max(p.range ?? 1, 1.2) })) && !stopped()) fail('cant_get_there');
          return;
        }
        // in a minecart, goto pushes it along the track: face where it should go and hold forward (the server moves the cart)
        if (boat && /minecart$/.test(boat.name ?? '')) {
          const range = Math.max(p.range ?? 1, 1.5), limit = Math.ceil(boat.position.distanceTo(to) * 20) + 200;
          let best = Infinity, still = 0;
          for (let i = 0; i < limit && !stopped(); i++) {
            const d = boat.position.distanceTo(to);
            if (d <= range) break;
            if (d < best - 0.05) { best = d; still = 0; } else if (++still > 60) break; // the track ends or turns away
            bot.moveVehicle(0, 1);
            await this.aim(to.offset(0, 1.6, 0), stopped); // tells the server where we face (mineflayer's lookAt doesn't while riding); one tick

          }
          bot.moveVehicle(0, 0);
          if (boat.position.distanceTo(to) > range + 1 && !stopped()) fail('cant_get_there');
          return;
        }
        let ok = await walkTo(bot, loco, to, { range: p.range, maxTicks: walkTicks(bot, to), cancelled: stopped });
        // a spot to stand on (solid under it) reached at the wrong height (beside the block it is
        // on top of): step onto the spot itself
        if (ok && !stopped() && Math.abs(bot.entity.position.y - p.pos[1]) >= 0.6 && bot.blockAt(to.offset(0, -1, 0))?.boundingBox === 'block') {
          ok = await walkTo(bot, loco, to, { range: 0.5, maxTicks: 400, cancelled: stopped });
        }
        if (!ok && !stopped()) {
          // a spot in mid-air (above a ladder's top, beside a tower) is not somewhere to stand: say so, for the replan
          const under = bot.blockAt(to.offset(0, -1, 0)), here = bot.blockAt(to);
          const floorless = under && under.boundingBox !== 'block' && !/water|lava|scaffolding/.test(under.name) && !/water|ladder|vine|scaffolding/.test(here?.name ?? '');
          if (floorless) fail(`cant_get_there: nothing to stand on at ${p.pos.join(' ')} (${under.name} under it; a spot on top of a block is the cell above it)`);
          // walking won't get there: dig and place the way a player would
          await this.travel(() => to, p.range, stopped);
        }
        return;
      }
      case 'approach': {
        if ('pos' in p.target) {
          const to = new Vec3(p.target.pos[0] + 0.5, p.target.pos[1], p.target.pos[2] + 0.5);
          const ok = await walkTo(bot, loco, to, { range: p.distance, maxTicks: walkTicks(bot, to), cancelled: stopped });
          if (!ok && !stopped()) fail('cant_get_there');
          return;
        }
        const ent = this.entity(p.target) ?? fail('target_not_seen');
        if (ent.position.distanceTo(bot.entity.position) <= p.distance) return;
        const ok = await walkTo(bot, loco, ent.position, { range: p.distance, maxTicks: 2400, cancelled: stopped, start: () => loco.approach(ent, { distance: p.distance }) });
        if (!ok && !stopped()) fail('cant_get_there');
        // it coasts ~0.3-0.5 past the line it stopped at: one who wanted to stand this far off (a
        // throw's range: a splash potion from 5.6 grazes the thrower) steps back to it, facing them
        const flat = () => Math.hypot(ent.position.x - bot.entity.position.x, ent.position.z - bot.entity.position.z);
        if (p.distance < 2.5 || !loco.drive) return; // within reach: close enough is close enough
        for (let i = 0; i < 12 && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) > 0.01 && !stopped(); i++) await bot.waitForTicks(1); // let the coast end
        if (flat() < p.distance - 0.3 && !stopped()) {
          loco.drive({ back: true });
          for (let i = 0; i < 20 && flat() < p.distance - 0.25 && !stopped(); i++) await bot.waitForTicks(1); // let go early: it coasts on
          loco.drive(null);
        }
        return;
      }
      case 'hotbar': bot.setQuickBarSlot(p.slot); return;
      case 'equip': {
        // already there (worn by an earlier try, or the off-hand holds it): nothing to do
        if (bot.inventory.slots[bot.getEquipmentDestSlot(p.to)]?.name === p.item) return;
        const it = this.item(p.item) ?? fail(`no_${p.item}`);
        await bot.equip(it, p.to);
        return;
      }
      case 'attack': {
        const ent = this.entity(p.target) ?? fail('target_not_seen');
        if (ent.type === 'player') fail('wont_attack_players');
        await this.reachEntity(ent, stopped);
        bot.attack(ent);
        return;
      }
      case 'kill': {
        if ('entity' in p.target && this.died.has(p.target.entity)) return; // already dead (the combat reflex got there first)
        const ent = this.entity(p.target) ?? fail('target_not_seen');
        if (ent.type === 'player') fail('wont_attack_players');
        // the combat skill as one step: chases, keeps arm's length, strikes at full charge; done once the target is dead or gone
        const c = new CombatSkill(bot, loco as unknown as CombatMover, ent.id, 'fight', (id) => this.o.isDead?.(id) ?? false);
        this.combat = c;
        const reason = await this.runSkill(c, stopped, () => c.tick());
        if (this.combat === c) { c.cancel(); this.combat = null; }
        if (reason && !stopped()) fail(reason);
        return;
      }
      case 'use': {
        if (!p.offhand) this.splashCheck();
        bot.activateItem(p.offhand);
        if (p.ticks > 0) { this.using = true; await wait(p.ticks); if (this.using) { bot.deactivateItem(); this.using = false; } }
        return;
      }
      case 'use_on': {
        const b = await this.reachBlock(p.pos, stopped);
        await bot.activateBlock(b);
        return;
      }
      case 'interact': {
        // hold it if we have it; a lead already on an animal has left the inventory, and right-clicking the fence is what ties it
        if (p.item) { const it = this.item(p.item); if (it && bot.heldItem?.type !== it.type) await bot.equip(it, 'hand'); }
        // right-clicking a block (a lever, a door, a bed) is the same input as on an entity; an
        // empty cell with an entity in it (an item frame, an armour stand) means that entity
        const inCell = 'pos' in p.target && bot.blockAt(new Vec3(...p.target.pos))?.boundingBox === 'empty' ? this.entityIn(p.target.pos) : null;
        if ('pos' in p.target && !inCell) { await bot.activateBlock(await this.reachBlock(p.target.pos, stopped)); return; }
        const ent = inCell ?? this.entity(p.target as Exclude<Target, { pos: unknown }>) ?? fail('target_not_seen');
        await this.reachEntity(ent, stopped);
        // a container on wheels or in a boat opens a window, as a chest does: deposit/withdraw use it
        if (ENTITY_CONTAINER.test(ent.name ?? '')) { this.shut(); this.opened = ent.name!; this.window = await bot.openContainer(ent); return; }
        // as the vanilla client does: interact-at a point on it (what an armour stand answers), then interact (everything else)
        const shearing = bot.heldItem?.name === 'shears';
        await bot.activateEntityAt(ent, ent.position.offset(0, ((ent as unknown as { height?: number }).height ?? 1.8) * 0.85, 0));
        await bot.activateEntity(ent);
        // a player picks up what the shears cut off (wool, a mooshroom's mushrooms), as after mining
        if (shearing) { await wait(8); const at = ent.position.clone(); await this.collectDrops(() => at, 4, () => true, stopped); }
        return;
      }
      case 'mount': {
        const ent = this.entity(p.target) ?? fail('target_not_seen');
        await this.reachEntity(ent, stopped);
        bot.mount(ent);
        for (let i = 0; i < 20 && !vehicleOf(bot) && !stopped(); i++) await this.ticksPass(1);
        if (!vehicleOf(bot) && !stopped()) fail('cant_mount');
        return;
      }
      case 'dismount': {
        if (!vehicleOf(bot)) return;
        // sneak gets you out (1.21.2+; mineflayer sends jump, which a boat ignores)
        const input = (inputs: object) => (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('player_input', { inputs });
        input({ shift: true });
        for (let i = 0; i < 20 && vehicleOf(bot) && !stopped(); i++) await this.ticksPass(1);
        input({});
        if (vehicleOf(bot) && !stopped()) fail('cant_dismount');
        return;
      }
      case 'collect': {
        await wait(8); // drops pop out and settle
        const wanted = (n: string) => !p.item || matches(n, p.item) || n.endsWith(`_${p.item}`); // "wool": any colour
        await this.collectDrops(() => bot.entity.position, p.within, wanted, stopped);
        return;
      }
      case 'mine': {
        // a cell that is already open (a cave a tunnel broke into, a block mined before a restart) is what mining wanted: carry on, as a player would
        if (/^(air|cave_air|void_air)$/.test(bot.blockAt(new Vec3(...p.pos))?.name ?? '')) return;
        const b = await this.reachBlock(p.pos, stopped);
        if (b.boundingBox === 'empty' && /^(air|cave_air|void_air|water|lava)$/.test(b.name)) fail(`nothing_there: ${b.name} at ${p.pos.join(' ')}`);
        if ((b as unknown as { diggable?: boolean }).diggable === false) fail('unbreakable');
        // never mine out the floor under our own feet over a drop (a staircase whose drop pickup walked
        // us onto the next step's floor, A11 grove sessions): step back beside it first, as a player does
        const cell = new Vec3(...p.pos), look = (q: Vec3) => bot.blockAt(q);
        if (floorDrop(look, bot.entity.position, cell, bot.entity.onGround)) {
          const spot = stepOffSpot(look, bot.entity.position, cell, BLOCK_REACH);
          if (spot) await walkTo(bot, this.loco, spot.offset(0.5, 0, 0.5), { range: 0.3, maxTicks: 100, cancelled: stopped });
          if (floorDrop(look, bot.entity.position, cell, bot.entity.onGround) || !lineOfSight(bot, eyeOf(bot), cell)) fail(`would_fall: ${p.pos.join(' ')} is the block you stand on, over a drop of more than 3 blocks; stand beside it to mine it`);
          await this.aim(cell.offset(0.5, 0.5, 0.5), stopped);
        }
        await equipFor(bot, b); // a player mines with the right tool they carry (stone by hand drops nothing)
        if (stopped()) return;
        const fresh = bot.blockAt(cell) ?? fail('not_loaded');
        if (AIR.test(fresh.name)) return;
        // Travel reuses the mining primitive, but only an explicit mine step chose to break this cell.
        const built = builtReason(bot, cell);
        if (built && mineMode === 'travel') fail(`blocked_by_build: ${p.pos.join(' ')}: ${built}`);
        if (fresh.stateId !== b.stateId) fail(`block_changed: ${p.pos.join(' ')} is now ${fresh.name}`);
        const t0 = Date.now(), was = fresh.stateId;
        const server = watchServerBlock(bot, cell);
        try {
          await bot.dig(fresh, 'ignore');
          // mineflayer marks it air when its timer ends; only the server's own update says it broke
          for (let i = 0; i < 20 && !server.states.some((id) => AIR.test(bot.registry.blocksByStateId[id]?.name ?? '')) && !stopped(); i++) await this.ticksPass(1);
        } finally { server.stop(); }
        if (!server.states.some((id) => AIR.test(bot.registry.blocksByStateId[id]?.name ?? '')) && !stopped()) {
          // refused (spawn protection, a claim, adventure mode): put back what the server says is there, and don't dig at it again
          const real = server.states.at(-1) ?? was;
          (bot.world as unknown as { setBlockStateId(p: Vec3, id: number): void }).setBlockStateId(cell, real);
          fail(`refused: the server kept the ${bot.registry.blocksByStateId[real]?.name ?? b.name} at ${p.pos.join(' ')} (protected here?)`);
        }
        this.o.onWork?.({ kind: 'mined', block: b.name, pos: p.pos, tool: bot.heldItem?.name ?? null, ms: Date.now() - t0, ...(built ? { built } : {}) });
        // it opened onto water or lava (an aquifer behind the wall): put a block back before it pours in, and say so
        const feet = bot.entity.position.floored();
        const fluid = fluidBeside(bot, cell, [feet, feet.offset(0, 1, 0)]); // the water we swim in isn't behind the wall
        if (fluid) {
          await sealCells(bot, [cell], (q) => this.aim(q, stopped), this.o.onWork);
          fail(`${fluid}_behind: ${p.pos.join(' ')} (sealed)`);
        }
        // a player picks up what the block dropped
        await wait(8);
        const at = new Vec3(p.pos[0] + 0.5, p.pos[1], p.pos[2] + 0.5);
        await this.collectDrops(() => at, 3, () => true, stopped);
        return;
      }
      case 'place': return this.place(p.item, new Vec3(...p.pos), stopped);
      case 'pillar': return this.pillar(p.item, p.height, stopped);
      case 'enclose': return this.enclose(p.item, stopped);
      case 'drop': {
        const items = bot.inventory.items().filter((i) => matches(i.name, p.item));
        if (!items.length) fail(`no_${p.item}`);
        if (p.to) {
          // a thrown stack flies ~2 blocks: stand off a little, then aim at their feet so it lands by them
          const to = p.to;
          const feet = () => { const w = this.where(to) ?? fail('target_not_seen'); return 'pos' in to ? w.offset(0, 0.2, 0) : w.offset(0, 0.3, 0); };
          const d = feet().distanceTo(bot.entity.position);
          if (d > 4.5) fail('too_far_to_throw');
          await this.aim(feet, stopped, 30);
        }
        let left = p.count === 'all' ? Infinity : p.count;
        for (const it of items) {
          if (left <= 0 || stopped()) break;
          const n = Math.min(left, it.count);
          await bot.toss(it.type, null, n);
          left -= n;
        }
        return;
      }
      case 'open': {
        this.shut();
        const b = await this.reachBlock(p.pos, stopped);
        // a gate, door or lever has nothing to open as a window: right-click it (a door already open stays open)
        // (one already open fails: the step would do nothing, and "close the open trapdoor" needs `close`)
        if (!WINDOWED.test(b.name)) { if (b.getProperties().open === true) fail('already_open'); await bot.activateBlock(b); return; }
        // a chest with a solid block on its lid doesn't open (vanilla): say so now, not after mineflayer's 20 s wait
        const lid = /^(chest|trapped_chest|ender_chest)$/.test(b.name) ? bot.blockAt(b.position.offset(0, 1, 0)) : null;
        if (lid && lid.boundingBox === 'block' && !lid.transparent) fail(`lid_blocked_by_${lid.name}`);
        this.opened = b.name; this.openedAt = b.position.clone();
        const opening = /^(furnace|blast_furnace|smoker)$/.test(b.name) ? bot.openFurnace(b) : STATION.test(b.name) ? bot.openBlock(b) : bot.openContainer(b);
        opening.catch(() => {}); // after our own timeout its rejection comes later, unobserved
        let timer: NodeJS.Timeout | undefined;
        try {
          this.window = await Promise.race([opening, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new ProgramFailure('did_not_open')), OPEN_MS); })]);
        } finally { clearTimeout(timer); }
        return;
      }
      case 'close': {
        if (this.shut()) await syncInventory(bot); // as at release: the view can miss what a click moved
        if (!p.pos) return;
        // shut a door, gate or trapdoor (one already shut stays shut)
        const b = bot.blockAt(new Vec3(...p.pos)) ?? fail('not_loaded');
        if (!('open' in b.getProperties())) { if (/chest|barrel|shulker_box|furnace|smoker|hopper/.test(b.name)) return; fail('nothing_to_close'); }
        if (b.getProperties().open === true) await bot.activateBlock(await this.reachBlock(p.pos, stopped));
        return;
      }
      case 'deposit':
      case 'withdraw': {
        const w = this.window ?? fail('no_container_open');
        const from = p.op === 'deposit' ? bot.inventory.items() : w.containerItems();
        const byType = new Map<number, number>();
        for (const it of from) if (matches(it.name, p.item)) byType.set(it.type, (byType.get(it.type) ?? 0) + it.count);
        if (!byType.size) fail(p.op === 'deposit' ? `no_${p.item}` : `none_in_container: no ${p.item}; ${windowContents(w, this.opened)}`);
        let left = p.count === 'all' ? Infinity : p.count;
        for (const [type, have] of byType) {
          if (left <= 0 || stopped()) break;
          const n = Math.min(left, have);
          const f = 'putFuel' in w ? w : null;
          // a furnace has slots, not a grid: fuel goes under the fire, anything else on top; we take from the slot that holds it
          const slotOf = () => [2, 0, 1].find((i) => w.slots[i]?.type === type);
          const move = f
            ? (p.op === 'deposit' ? (FUEL.test(bot.registry.items[type]?.name ?? '') ? f.putFuel(type, null, n) : f.putInput(type, null, n)) : (slotOf() === 0 ? f.takeInput() : slotOf() === 1 ? f.takeFuel() : f.takeOutput()))
            : (p.op === 'deposit' ? (w as Window).deposit(type, null, n) : (w as Window).withdraw(type, null, n));
          try { await move; } catch (err) { fail(/full/i.test((err as Error).message) ? (p.op === 'deposit' ? 'container_full' : 'inventory_full') : `${p.op}_failed`); }
          left -= n;
        }
        return;
      }
      case 'click': {
        const w = this.window ?? bot.inventory;
        if (p.slot >= w.slots.length) fail('no_such_slot');
        // a click on an empty slot with nothing held does nothing (an output that shows nothing: no recipe or pattern picked)
        if (!w.slots[p.slot] && !w.selectedItem && p.button !== 'swap') fail(`slot_empty: slot ${p.slot} is empty; ${windowContents(w, this.window ? this.opened : 'inventory')}`);
        const [button, mode] = p.button === 'swap' ? [p.hotbar!, 2] : CLICK[p.button]!;
        await bot.clickWindow(p.slot, button, mode);
        await this.ticksPass(2); // the server answers with the slots it changed
        // a shift-click is predicted, and mineflayer gets some wrong (a smithing or stonecutter result it never moves): have the server resend the window
        if (p.button === 'shift' && this.window) {
          const sync = (bot as unknown as { _syncWindow?: (w: unknown) => Promise<void> })._syncWindow;
          if (sync) await Promise.race([sync(this.window).catch(() => {}), bot.waitForTicks(20)]);
        }
        return;
      }
      case 'put': return this.put(p.item, p.slot, p.count);
      case 'button': {
        const w = this.window ?? fail('no_container_open');
        const press = (id: number) => (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('enchant_item', { windowId: w.id, enchantment: id });
        if (p.id !== null) { press(p.id); await this.ticksPass(3); return; }
        // the first option whose result is the item asked for (a player reads the icons; we read the output slot)
        const out = (w as unknown as { craftingResultSlot?: number }).craftingResultSlot ?? -1;
        if (out < 0) fail('no_output_slot');
        for (let id = 0; id < 40 && !stopped(); id++) {
          press(id);
          await this.ticksPass(3);
          const got = w.slots[out];
          if (got && matches(got.name, p.item!)) return;
          if (!got && id > 0) break; // past the last option nothing shows
        }
        fail('no_such_option');
        return;
      }
      case 'rename': {
        if (!this.window || !/anvil/.test(this.opened ?? '')) fail('no_anvil_open');
        (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('name_item', { name: p.text });
        await this.ticksPass(3);
        return;
      }
      case 'trade': {
        const ent = this.entity(p.target) ?? fail('target_not_seen');
        if (ent.name !== 'villager') fail('not_a_villager');
        await this.reachEntity(ent, stopped);
        const wasOpen = !!bot.currentWindow;
        this.shut();
        if (wasOpen) await this.ticksPass(2); // the server shuts it before the villager is asked again
        const v = await bot.openVillager(ent);
        try {
          const t = v.trades?.[p.index] ?? fail('no_such_trade');
          if (t.tradeDisabled) fail('sold_out');
          try { await bot.trade(v, p.index, p.count); } catch (err) { fail(/not enough|missing|requires/i.test((err as Error).message) ? 'cant_pay' : 'trade_failed'); }
        } finally { try { v.close(); } catch { /* gone */ } }
        return;
      }
      case 'write_book': {
        const book = bot.inventory.items().find((i) => i.name === 'writable_book') ?? fail('no_writable_book');
        try {
          if (p.title) await (bot as unknown as { signBook(s: number, p: string[], a: string, t: string): Promise<void> }).signBook(book.slot, p.pages, bot.username, p.title);
          else await bot.writeBook(book.slot, p.pages);
        } catch { fail('book_not_written'); }
        return;
      }
      case 'glide': {
        const torso = bot.inventory.slots[bot.getEquipmentDestSlot('torso')];
        if (torso?.name !== 'elytra') { const e = this.item('elytra') ?? fail('no_elytra'); await bot.equip(e, 'torso'); }
        if (bot.entity.onGround) {
          // take off: walk forward off the edge we face (the fall guard lets a glider go), then open the wings once falling
          if (!loco.drive) fail('unsupported');
          loco.drive!({ forward: true }, { mayFall: true });
          try { for (let i = 0; i < 40 && !(bot.entity.velocity.y < -0.3 && !bot.entity.onGround) && !stopped(); i++) await this.ticksPass(1); } finally { loco.drive!(null); }
          if (bot.entity.onGround) fail('nothing_to_glide_off');
        }
        openWings(bot);
        for (let i = 0; i < 10 && !(bot.entity as unknown as { elytraFlying?: boolean }).elytraFlying && !stopped(); i++) await this.ticksPass(1);
        if (!(bot.entity as unknown as { elytraFlying?: boolean }).elytraFlying && !stopped()) fail('cant_glide');
        // glide the way we face, nose kept so we sink slower than 0.5 a tick (vanilla then keeps
        // resetting the fall distance, so the landing doesn't hurt), as a player feathers the glide
        let pitch = bot.entity.pitch; // mineflayer: up is positive
        for (let i = 0; i < p.ticks && !bot.entity.onGround && !(bot.entity as unknown as { isInWater?: boolean }).isInWater && !stopped(); i++) {
          const vy = bot.entity.velocity.y;
          pitch = Math.max(-30 * DEG, Math.min(20 * DEG, pitch + (vy < -0.45 ? 4 : -1) * DEG));
          bot.entity.pitch = pitch; // the camera is ours while gliding; locomotion's spring would lag a feathered glide
          this.loco.lookAt?.(null);
          await this.ticksPass(1);
        }
        return;
      }
      case 'beacon': {
        if (!this.window || this.opened !== 'beacon') fail('no_beacon_open');
        const id = (n: string) => bot.registry.effectsByName[n.split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join('')]?.id;
        (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('set_beacon_effect', { primary_effect: id(p.primary), secondary_effect: p.secondary ? id(p.secondary) : undefined });
        await this.ticksPass(3);
        return;
      }
      case 'sign': {
        const b = await this.reachBlock(p.pos, stopped);
        if (!/_sign$/.test(b.name)) fail('not_a_sign');
        // the side we face is the one we edit: a standing sign's text faces its rotation, a wall sign's its facing
        const props = b.getProperties() as { rotation?: number; facing?: string };
        const normal = props.rotation !== undefined
          ? new Vec3(-Math.sin((props.rotation * 22.5 * Math.PI) / 180), 0, Math.cos((props.rotation * 22.5 * Math.PI) / 180))
          : new Vec3(props.facing === 'east' ? 1 : props.facing === 'west' ? -1 : 0, 0, props.facing === 'south' ? 1 : props.facing === 'north' ? -1 : 0);
        const toMe = bot.entity.position.minus(b.position.offset(0.5, 0, 0.5));
        const back = toMe.x * normal.x + toMe.z * normal.z < 0;
        await bot.activateBlock(b); // opens the editor (the server lets the one who clicked it write)
        await this.ticksPass(3);
        bot.updateSign(b, p.lines.join('\n'), back);
        await this.ticksPass(3);
        return;
      }
      case 'fuel': {
        const w = this.window;
        const f = (w && 'putFuel' in w ? (w as unknown as { putFuel(t: number, m: null, n: number): Promise<void>; fuelItem(): unknown; inputItem(): { count: number } | null }) : null) ?? fail('no_furnace_open');
        if (f.fuelItem()) return; // already has fuel
        const toCook = f.inputItem()?.count ?? 0;
        if (!toCook) fail('nothing_to_cook: put the input in first');
        // the best fuel we carry, enough for what is in it (coal cooks 8, wood 1.5, a stick 0.5)
        for (const [re, per] of BURNS) {
          const it = bot.inventory.items().find((i) => re.test(i.name));
          if (!it) continue;
          const n = Math.min(it.count, Math.ceil(toCook / per));
          try { await f.putFuel(it.type, null, n); } catch { fail('fuel_failed'); }
          return;
        }
        fail('no_fuel: carry coal, charcoal, wood or planks');
        return;
      }
      case 'swap_hands': {
        // the F key: a player-action packet, no window
        (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('block_dig', { status: 6, location: { x: 0, y: 0, z: 0 }, face: 0, sequence: 0 });
        await this.ticksPass(3);
        return;
      }
      case 'fish': {
        if (bot.heldItem?.name !== 'fishing_rod') { const rod = this.item('fishing_rod') ?? fail('no_fishing_rod'); await bot.equip(rod, 'hand'); }
        // cast at open water in sight, as a player turns to the pond first (unless already looking at water)
        const look = bot.blockAtCursor?.(16, (b: Block) => b.name !== 'air');
        if (!/water/.test(look?.name ?? '')) {
          const me = bot.entity.position, eye = eyeOf(bot);
          const water = (q: Vec3) => /water/.test(bot.blockAt(q)?.name ?? '');
          const open = (q: Vec3) => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => water(q.offset(dx!, 0, dz!))).length;
          // the middle of the water, not too close: a cast that lands a little long or short still lands in it
          const pond = blocksWithin(bot, (n) => n === 'water', 12, 200)
            .filter((q) => bot.blockAt(q.offset(0, 1, 0))?.name === 'air' && q.distanceTo(me) >= 2.5 && lineOfSight(bot, eye, q.offset(0, 1, 0)))
            .sort((a, c) => Math.abs(a.distanceTo(me) - 5) - 2 * open(a) - (Math.abs(c.distanceTo(me) - 5) - 2 * open(c)))[0];
          if (pond) {
            const to = pond.offset(0.5, 1, 0.5), flat = Math.hypot(to.x - eye.x, to.z - eye.z);
            const pitch = castPitch(flat, eye.y - to.y);
            await this.aim(eye.offset(((to.x - eye.x) / flat) * 4, Math.tan(pitch) * 4, ((to.z - eye.z) / flat) * 4), stopped, 20);
          }
        }
        let over = false, err: Error | null = null;
        // mineflayer casts, watches for the bite splash by the bobber and reels in
        void bot.fish().then(() => { over = true; }, (e: Error) => { over = true; err = e; });
        for (let i = 0; i < p.ticks && !over && !stopped(); i++) await this.ticksPass(1);
        if (!over) { bot.activateItem(); await this.ticksPass(2); if (!stopped()) fail('no_bite'); return; } // reel the line back in
        if (err) fail('line_lost');
        await wait(30); // the catch flies to us
        return;
      }
      case 'craft': {
        this.shut(); // crafting opens its own table
        const id = bot.registry.itemsByName[p.item]?.id ?? fail('not_craftable');
        let recipe = bot.recipesFor(id, null, 1, null)[0];
        let table: Block | null = null;
        if (!recipe) {
          table = bot.findBlock({ matching: (b) => b.name === 'crafting_table', maxDistance: BLOCK_REACH + 1 });
          if (table && (table.position.offset(0.5, 0.5, 0.5).distanceTo(eyeOf(bot)) > BLOCK_REACH || !lineOfSight(bot, eyeOf(bot), table.position))) table = null;
          recipe = table ? bot.recipesFor(id, null, 1, table)[0] : undefined;
          if (!recipe) fail(table || !bot.recipesAll(id, null, true).length ? `missing_ingredients: ${shortfall(bot, id, p.item)}` : 'needs_table');
        }
        const per = (recipe!.result as { count?: number }).count ?? 1;
        await bot.craft(recipe!, Math.ceil(p.count / per), table ?? undefined);
        if (!table) await syncInventory(bot);
        this.o.onWork?.({ kind: 'crafted', item: p.item, times: Math.ceil(p.count / per) });
        return;
      }
      case 'sleep': {
        const b = await this.reachBlock(p.pos, stopped);
        if (!bot.isABed(b)) fail('not_a_bed');
        try { await bot.sleep(b); } catch (err) { fail(/day|not night|can only sleep/i.test((err as Error).message) ? 'not_night' : /monster/i.test((err as Error).message) ? 'monsters_nearby' : 'cant_sleep'); }
        return;
      }
      case 'wake': if (bot.isSleeping) await bot.wake(); return;
      case 'say': {
        if (this.says >= MAX_SAYS) fail('too_much_chat');
        const gap = this.lastSay + SAY_GAP_TICKS - this.ticks;
        if (gap > 0) await wait(gap);
        this.says++;
        this.lastSay = this.ticks;
        this.o.say(p.text);
        return;
      }
      case 'get': {
        const target = countOf(inventory(bot), p.item) + p.count;
        const g = new GatherSkill(bot, loco, p.item, target, this.o.onWork, null, (t, r, s) => this.travel(t, r, s));
        this.gather = g;
        const reason = await this.runSkill(g, stopped);
        if (this.gather === g) { g.cancel(); this.gather = null; }
        if (reason && !stopped()) fail(reason);
        return;
      }
    }
  }

  // ---- helpers -----------------------------------------------------------------------------

  /**
   * Row a boat: the rider's client moves a boat (vanilla is client-authoritative for it; the
   * server re-runs the move with its own collisions and corrects us if we are off), so we do what
   * the vanilla client does on still water, each tick: the steering keys turn it (the turn rate
   * builds up and decays), forward pushes 0.04 a tick, water friction keeps 0.9 of the speed,
   * and the new position goes to the server. Deliberate limits: open water only (it stops at a
   * solid block or the shore instead of beaching), no waves, currents or ice.
   */
  private async rowBoat(boat: Entity, forward: number, left: number, ticks: number, stopped: () => boolean, to?: { pos: Vec3; range: number }): Promise<boolean> {
    let reached = false;
    const bot = this.bot, client = (bot as unknown as { _client: { write(n: string, d: object): void; on(e: string, f: (p: { x: number; y: number; z: number }) => void): void; removeListener(e: string, f: unknown): void } })._client;
    let yaw = ((-boat.yaw * 180) / Math.PI + 180) % 360; // Minecraft degrees (0 south, 90 west)
    let turn = 0;
    const pos = boat.position.clone(), vel = new Vec3(0, 0, 0);
    const corrected = (pk: { x: number; y: number; z: number }) => { pos.set(pk.x, pk.y, pk.z); vel.set(0, 0, 0); };
    client.on('vehicle_move', corrected);
    try {
      for (let i = 0; i < ticks + 20 && !stopped() && vehicleOf(bot) === boat; i++) {
        let held = i < ticks; // after letting go it glides to a stop
        let f = held ? forward : 0, l = held ? left : 0;
        if (to && held) {
          // row towards a spot: steer at it (easing off as the turn builds up), push when roughly facing it
          const dx = to.pos.x - pos.x, dz = to.pos.z - pos.z;
          if (Math.hypot(dx, dz) <= to.range) { reached = true; held = false; f = 0; l = 0; }
          else {
            const err = ((((Math.atan2(-dx, dz) * 180) / Math.PI - yaw) % 360) + 540) % 360 - 180, slack = 4 + Math.abs(turn) * 3;
            l = err < -slack ? 1 : err > slack ? -1 : 0;
            f = Math.abs(err) < 50 ? 1 : 0;
          }
        }
        client.write('player_input', { inputs: { forward: f > 0, backward: f < 0, left: l > 0, right: l < 0 } });
        if (l > 0) turn -= 1; else if (l < 0) turn += 1;
        yaw += turn;
        turn *= 0.9;
        const push = f > 0 ? 0.04 : f < 0 ? -0.005 : l !== 0 ? 0.005 : 0;
        vel.x += Math.sin((-yaw * Math.PI) / 180) * push;
        vel.z += Math.cos((yaw * Math.PI) / 180) * push;
        vel.x *= 0.9; vel.z *= 0.9;
        const next = pos.plus(vel);
        // the boat is 1.375 wide: stop short of anything that isn't water at its level
        const ahead = next.plus(new Vec3(Math.sign(vel.x) * 0.7, 0.1, Math.sign(vel.z) * 0.7)).floored();
        const water = (v: Vec3) => /water|bubble_column|kelp|seagrass/.test(bot.blockAt(v)?.name ?? '') || bot.blockAt(v)?.boundingBox === 'empty' && /water/.test(bot.blockAt(v.offset(0, -1, 0))?.name ?? '');
        if (!water(ahead) || !water(new Vec3(Math.floor(next.x), Math.floor(pos.y + 0.1), Math.floor(next.z)))) vel.set(0, 0, 0);
        else pos.set(next.x, next.y, next.z);
        client.write('vehicle_move', { x: pos.x, y: pos.y, z: pos.z, yaw, pitch: 0, onGround: false });
        boat.position.set(pos.x, pos.y, pos.z); // our own view of where it is (the server doesn't echo the rider)
        boat.yaw = Math.PI - (yaw * Math.PI) / 180;
        bot.entity.position.set(pos.x, pos.y + 0.4, pos.z);
        await this.ticksPass(1);
        if (!held && vel.norm() < 0.01) break;
        if (to && reached && i >= ticks) break;
      }
    } finally {
      client.write('player_input', { inputs: {} });
      client.removeListener('vehicle_move', corrected);
    }
    return reached;
  }

  /**
   * Ride a horse (donkey, mule, camel, a pig with a carrot on a stick, a strider): like a boat,
   * the rider's client moves it and the server re-runs the move with its own collisions. It walks
   * where we look at its own speed (the server's movement-speed attribute; a pig gets vanilla's
   * 0.225 of it), with ordinary walking physics sized to its body and a 1-block step. Deliberate
   * limits: no charged horse jump, no camel dash; a pig's carrot boost is not modelled.
   */
  private async rideMount(mount: Entity, forward: number, left: number, ticks: number, stopped: () => boolean): Promise<void> {
    const bot = this.bot, client = (bot as unknown as { _client: { write(n: string, d: object): void; on(e: string, f: (p: { x: number; y: number; z: number }) => void): void; removeListener(e: string, f: unknown): void } })._client;
    const phys = Physics(bot.registry, bot.world);
    phys.playerHalfWidth = ((mount as unknown as { width?: number }).width ?? 1.4) / 2;
    phys.playerHeight = (mount as unknown as { height?: number }).height ?? 1.6;
    phys.stepHeight = 1;
    const attrs = (mount as unknown as { attributes?: Record<string, { value: number }> }).attributes ?? {};
    const base = attrs[phys.movementSpeedAttribute]?.value ?? attrs['generic.movement_speed']?.value ?? 0.225;
    const speed = mount.name === 'pig' ? base * 0.225 : base;
    const body = new PlayerState(bot, {});
    body.pos = mount.position.clone(); body.vel = new Vec3(0, 0, 0); body.onGround = true; body.isInWater = false; body.isInLava = false; body.jumpTicks = 0; body.jumpQueued = false;
    body.attributes = { [phys.movementSpeedAttribute]: { value: speed, modifiers: [] } };
    const corrected = (pk: { x: number; y: number; z: number }) => { body.pos.set(pk.x, pk.y, pk.z); body.vel.set(0, 0, 0); };
    client.on('vehicle_move', corrected);
    try {
      for (let i = 0; i < ticks + 10 && !stopped() && vehicleOf(bot) === mount; i++) {
        const held = i < ticks;
        body.yaw = bot.entity.yaw; body.pitch = 0; // it goes where the rider looks
        body.control = { forward: held && forward > 0, back: held && forward < 0, left: held && left > 0, right: held && left < 0, jump: false, sprint: false, sneak: false };
        client.write('player_input', { inputs: { forward: held && forward > 0, backward: held && forward < 0, left: held && left > 0, right: held && left < 0 } });
        phys.simulatePlayer(body, bot.world);
        const yawDeg = ((-body.yaw * 180) / Math.PI + 180) % 360;
        client.write('vehicle_move', { x: body.pos.x, y: body.pos.y, z: body.pos.z, yaw: yawDeg, pitch: 0, onGround: body.onGround });
        mount.position.set(body.pos.x, body.pos.y, body.pos.z);
        mount.yaw = body.yaw;
        bot.entity.position.set(body.pos.x, body.pos.y + phys.playerHeight * 0.85, body.pos.z);
        await this.ticksPass(1);
        if (!held && body.vel.x ** 2 + body.vel.z ** 2 < 1e-4) break;
      }
    } finally {
      client.write('player_input', { inputs: {} });
      client.removeListener('vehicle_move', corrected);
    }
  }

  /**
   * Turn the camera onto a point. On foot through locomotion's spring; riding (mineflayer's
   * physics tick, which the spring runs on, is off then) straight there, and the server is told,
   * as the vanilla client sends its rotation while it rides (a minecart goes the way we face).
   */
  private async aim(p: Vec3 | (() => Vec3), stopped: () => boolean, maxTicks?: number, tol?: { yaw: number; pitch: number }): Promise<void> {
    const bot = this.bot;
    if (!vehicleOf(bot)) return aimAt(bot, this.loco, p, stopped, maxTicks, tol);
    const q = typeof p === 'function' ? p() : p, eye = eyeOf(bot);
    bot.entity.yaw = yawTo(eye.x, eye.z, q.x, q.z);
    bot.entity.pitch = pitchTo(q.x - eye.x, q.y - eye.y, q.z - eye.z);
    (bot as unknown as { _client: { write(n: string, d: object): void } })._client.write('look', { yaw: 180 - (bot.entity.yaw * 180) / Math.PI, pitch: (-bot.entity.pitch * 180) / Math.PI, flags: { onGround: false, hasHorizontalCollision: false } });
    await this.ticksPass(1);
  }

  /** close the window we opened, if any */
  /** shut any open window; true if one was open */
  async resync(): Promise<void> {
    if (this.shut()) await syncInventory(this.bot);
  }

  private shut(): boolean {
    const had = !!this.window || !!this.bot.currentWindow;
    if (this.window) {
      // a block container's contents as we leave them, for later views (a replan after loading a smoker knows the beef is in it)
      if (this.openedAt && KEEPS.test(this.opened ?? '')) rememberContents(this.bot, this.openedAt, slotsText(this.window));
      try { this.bot.closeWindow(this.window as Parameters<Bot['closeWindow']>[0]); } catch { /* gone */ }
      this.window = null;
    }
    this.openedAt = null;
    // a window a right-click opened (a villager's trades, a chest by interact) is open too: a player shuts it before the next
    const cur = this.bot.currentWindow;
    if (cur) { try { this.bot.closeWindow(cur); } catch { /* gone */ } }
    return had;
  }

  /** put `count` of an item from our inventory into `slot` of the open window (or our inventory) */
  private async put(item: string, slot: number, count: number | 'all'): Promise<void> {
    const bot = this.bot, w = this.window ?? bot.inventory;
    if (slot >= w.slots.length) fail('no_such_slot');
    const there = w.slots[slot];
    if (there && !matches(there.name, item)) fail('slot_taken');
    // our own items in this window: its inventory section (or, in our inventory, every slot but the crafting result)
    const start = this.window ? w.inventoryStart : 1, end = this.window ? w.inventoryEnd : w.slots.length;
    const sources: number[] = [];
    for (let i = start; i < end; i++) if (i !== slot && w.slots[i] && matches(w.slots[i]!.name, item)) sources.push(i);
    if (!sources.length) fail(`no_${item}`);
    const ours = () => { let n = 0; for (let i = start; i < end; i++) if (i !== slot && w.slots[i] && matches(w.slots[i]!.name, item)) n += w.slots[i]!.count; return n; };
    const before = ours();
    let left = count === 'all' ? Infinity : count;
    for (const src of sources) {
      if (left <= 0) break;
      const n = w.slots[src]!.count;
      await bot.clickWindow(src, 0, 0); // pick the stack up
      if (left >= n) { await bot.clickWindow(slot, 0, 0); left -= n; } // put all of it down
      else {
        for (let k = 0; k < left; k++) await bot.clickWindow(slot, 1, 0); // one at a time
        left = 0;
        await bot.clickWindow(src, 0, 0); // the rest goes back
      }
      if (w.selectedItem) await bot.clickWindow(src, 0, 0); // the slot was full: keep what didn't fit
    }
    await this.ticksPass(2); // the server's corrections arrive (a slot that holds one item)
    if (w.selectedItem) { const back = sources.find((i) => !w.slots[i] || matches(w.slots[i]!.name, item)) ?? w.firstEmptyInventorySlot?.() ?? sources[0]!; await bot.clickWindow(back, 0, 0); await this.ticksPass(1); }
    // fewer went in than asked (a brewing slot holds one bottle): say so, so a replan can spread them
    if (count !== 'all' && before - ours() < Math.min(count, before)) fail('slot_full');
  }

  /** run a skill inline as one step until it is done (null) or fails (its reason); `each` runs every tick */
  private runSkill(skill: { start(ctl: SkillCtl): void }, stopped: () => boolean, each?: () => void): Promise<string | null> {
    const bot = this.bot;
    return new Promise<string | null>((resolve) => {
      let over = false;
      const end = (r: string | null) => { if (over) return; over = true; bot.removeListener('physicsTick', step); resolve(r); };
      const ctl: SkillCtl = { token: { get cancelled() { return stopped(); } }, done: () => end(null), fail: (r) => end(r) };
      const step = () => { if (stopped()) end('stopped'); else if (!over) each?.(); };
      bot.on('physicsTick', step);
      skill.start(ctl);
    });
  }

  /** a perceived entity (not dead, within sight range), or null */
  private entity(t: Target): Entity | null {
    const bot = this.bot;
    // a block position names what stands in that cell ("the minecart on that rail")
    const e = 'entity' in t ? bot.entities[t.entity] : 'player' in t ? bot.players[t.player]?.entity : this.entityIn(t.pos) ?? undefined;
    if (!e || e === bot.entity || this.o.isDead?.(e.id)) return null;
    return e.position.distanceTo(bot.entity.position) <= SEE_RANGE ? e : null;
  }

  /** a perceived non-player entity standing or hanging in this block cell */
  private entityIn(pos: [number, number, number]): Entity | null {
    return Object.values(this.bot.entities).find((e) => e !== this.bot.entity && e.type !== 'player' && !this.o.isDead?.(e.id)
      && Math.floor(e.position.x) === pos[0] && Math.floor(e.position.y) === pos[1] && Math.floor(e.position.z) === pos[2]) ?? null;
  }

  private where(t: Target): Vec3 | null {
    if ('pos' in t) return new Vec3(t.pos[0] + 0.5, t.pos[1], t.pos[2] + 0.5);
    return this.entity(t)?.position ?? null;
  }

  /** the point a look at `t` is for: a block's middle; an entity's head, or its body for something shot or thrown (clear of what it stands on) */
  private targetPoint(t: Target): Vec3 | null {
    if ('pos' in t) return new Vec3(t.pos[0] + 0.5, t.pos[1] + 0.5, t.pos[2] + 0.5);
    const e = this.entity(t);
    const h = (e as unknown as { height?: number } | null)?.height ?? 1.8;
    return e ? e.position.offset(0, h * (this.flight() ? 0.6 : 0.85), 0) : null;
  }

  private aimPoint(t: Target): Vec3 | null {
    const at = this.targetPoint(t);
    const f = this.flight();
    if (!at || !f) return at;
    // over a far target, as a player aims: a point on the arc's opening line, 4 blocks out
    const eye = eyeOf(this.bot), flat = Math.hypot(at.x - eye.x, at.z - eye.z);
    const pitch = flat > 1 ? launchPitch(flat, at.y - eye.y, f) : null;
    return pitch === null ? at : eye.offset(((at.x - eye.x) / flat) * 4, Math.tan(pitch) * 4, ((at.z - eye.z) / flat) * 4);
  }

  /**
   * A splash or lingering potion breaks on what it hits and reaches everything within 4 blocks, the
   * thrower too: one thrown under this look that comes down near (not at) our feet is refused, as a
   * player would not throw it (it hits the near side of what it is thrown at, so 5 blocks is the least).
   */
  private splashCheck(): void {
    const bot = this.bot, f = this.flight();
    if (!f || !/^(splash|lingering)_potion$/.test(bot.heldItem?.name ?? '')) return;
    const a = bot.entity.pitch + ((f.up ?? 0) * Math.PI) / 180;
    let x = 0, y = eyeOf(bot).y - bot.entity.position.y, vx = f.speed * Math.cos(a), vy = f.speed * Math.sin(a);
    for (let t = 0; t < 200 && y > 0; t++) { x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - f.gravity; }
    if (x > 1.5 && x < 5.3) fail(`too close to throw it, it comes down ${x.toFixed(1)} blocks away: it splashes all within 4, so throw from about 6 blocks off (approach it to distance 6)`);
  }

  /** how what is in hand flies when shot or thrown, if it does */
  private flight(): { speed: number; gravity: number; up?: number } | null {
    const name = this.bot.heldItem?.name ?? '';
    return FLIGHT.find(([re]) => re.test(name))?.[1] ?? null;
  }

  /** eye-to-hitbox distance, roughly (vanilla measures to the nearest point of the box) */
  private entityDist(e: Entity): number {
    const eye = eyeOf(this.bot);
    const h = (e as unknown as { height?: number }).height ?? 1.8, w = ((e as unknown as { width?: number }).width ?? 0.6) / 2;
    const cx = Math.max(e.position.x - w, Math.min(eye.x, e.position.x + w));
    const cy = Math.max(e.position.y, Math.min(eye.y, e.position.y + h));
    const cz = Math.max(e.position.z - w, Math.min(eye.z, e.position.z + w));
    return eye.distanceTo(new Vec3(cx, cy, cz));
  }

  /** walk up to an entity if it is out of reach (as far as the way allows: a fence may stand between), then face it */
  private async reachEntity(e: Entity, stopped: () => boolean): Promise<void> {
    if (this.entityDist(e) > ENTITY_REACH) await walkTo(this.bot, this.loco, e.position.clone(), { range: 2, maxTicks: 1200, cancelled: stopped });
    await this.faceEntity(e, stopped);
    if (this.entityDist(e) > ENTITY_REACH && !stopped()) fail('out_of_reach');
  }

  private async faceEntity(e: Entity, stopped: () => boolean): Promise<void> {
    await this.aim(() => e.position.offset(0, ((e as unknown as { height?: number }).height ?? 1.8) * 0.85, 0), stopped, 12);
  }

  /** the block at `pos` if it is in reach and in sight; aims at it */
  private async reachBlock(pos: [number, number, number], stopped: () => boolean): Promise<Block> {
    const v = new Vec3(...pos);
    const b = this.bot.blockAt(v) ?? fail('not_loaded');
    await this.walkInReach(v, stopped);
    if (!lineOfSight(this.bot, eyeOf(this.bot), v)) fail('not_in_sight');
    await this.aim(v.offset(0.5, 0.5, 0.5), stopped);
    return b;
  }

  /** walk over dropped items in sight within `within` of `centre` until none are left (or the ones left can't be reached) */
  private async collectDrops(centre: () => Vec3, within: number, wanted: (name: string) => boolean, stopped: () => boolean): Promise<void> {
    const bot = this.bot, skip = new Set<number>();
    const fallingAway = (q: Vec3) => { const f = q.floored(); for (let d = 0; d <= 4; d++) { const b = bot.blockAt(f.offset(0, -d, 0)); if (!b || b.boundingBox === 'block' || /water|lava/.test(b.name)) return false; } return true; };
    for (let i = 0; i < 12 && !stopped(); i++) {
      const c = centre(), me = bot.entity.position, eye = eyeOf(bot);
      const drop = Object.values(bot.entities)
        .filter((e) => e.name === 'item' && !skip.has(e.id) && e.position.distanceTo(c) <= within
          && wanted(e.getDroppedItem?.()?.name ?? '') && lineOfSight(bot, eye, e.position.offset(0, 0.25, 0).floored())
          && !fallingAway(e.position)) // falling down a shaft we opened: not worth following
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!drop) return;
      await walkTo(bot, this.loco, drop.position.clone(), { range: 0.3, maxTicks: 100, cancelled: stopped });
      await this.ticksPass(4);
      if (bot.entities[drop.id]) skip.add(drop.id); // couldn't get it: try the others
    }
  }

  /** a player walks up to a block before using it: get within reach of `v` (or fail) */
  private async walkInReach(v: Vec3, stopped: () => boolean): Promise<void> {
    const far = () => v.offset(0.5, 0.5, 0.5).distanceTo(eyeOf(this.bot)) > BLOCK_REACH;
    if (far()) await walkTo(this.bot, this.loco, v.offset(0.5, 0, 0.5), { range: 3, maxTicks: 1200, cancelled: stopped });
    if (far() && !stopped()) fail('out_of_reach');
  }

  private item(name: string) {
    return this.bot.inventory.items().find((i) => matches(i.name, name)) ?? null;
  }

  /** the nearest entity of a type in sight within `within`, or null */
  private seen(type: string, within: number): Entity | null {
    const bot = this.bot, eye = eyeOf(bot);
    let best: Entity | null = null, bestD = within;
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || this.o.isDead?.(e.id)) continue;
      const name = e.type === 'player' ? 'player' : e.name ?? '';
      if (name !== type) continue;
      const d = e.position.distanceTo(bot.entity.position);
      if (d > bestD) continue;
      const mid = e.position.offset(0, ((e as unknown as { height?: number }).height ?? 1) / 2, 0).floored();
      if (!lineOfSight(bot, eye, mid)) continue;
      best = e; bestD = d;
    }
    return best;
  }

  /**
   * Put down an item that becomes an entity (a minecart, a boat, an armour stand, a spawn egg) at
   * `at`, as a player does: use it on the rail there, on the water there, or on the floor under
   * an empty cell. Done when the new entity shows up.
   */
  private async placeEntity(it: { type: number; name: string }, at: Block, stopped: () => boolean): Promise<void> {
    const bot = this.bot;
    const onto = /rail$/.test(at.name) || at.boundingBox === 'block' || /water/.test(at.name) ? at : bot.blockAt(at.position.offset(0, -1, 0)) ?? fail('not_loaded');
    if (/minecart/.test(it.name) && !/rail$/.test(onto.name)) fail('minecart_needs_rail');
    const before = new Set(Object.keys(bot.entities));
    const b = await this.reachBlock([onto.position.x, onto.position.y, onto.position.z], stopped);
    if (bot.heldItem?.type !== it.type) await bot.equip(it as Parameters<Bot['equip']>[0], 'hand');
    if (/water/.test(b.name)) {
      // a boat goes on water by using it where you look (the client ray-casts to the fluid)
      await this.aim(b.position.offset(0.5, 0.9, 0.5), stopped, 20);
      bot.activateItem();
    } else {
      await this.aim(b.position.offset(0.5, /rail$/.test(b.name) ? 0.1 : 1, 0.5), stopped, 20);
      await bot.activateBlock(b, new Vec3(0, 1, 0));
    }
    for (let i = 0; i < 10 && !stopped(); i++) {
      await this.ticksPass(1);
      if (Object.keys(bot.entities).some((k) => !before.has(k) && bot.entities[k]!.position.distanceTo(b.position.offset(0.5, 1, 0.5)) < 2.5 && bot.entities[k]!.name !== 'item')) return;
    }
    if (!stopped()) fail('not_placed');
  }

  private async place(itemName: string, pos0: Vec3, stopped: () => boolean): Promise<void> {
    const bot = this.bot;
    const it = this.item(itemName) ?? fail(`no_${itemName}`);
    // seeds or a sapling aimed at the soil itself: a player plants by clicking the farmland, so it goes in the cell above
    const soil = bot.blockAt(pos0), up = bot.blockAt(pos0.offset(0, 1, 0));
    const pos = soil && up && PLANTED.test(it.name) && SOIL.test(soil.name) && REPLACEABLE.test(up.name) ? pos0.offset(0, 1, 0) : pos0;
    const here = bot.blockAt(pos) ?? fail('not_loaded');
    if (ENTITY_ITEM.test(it.name)) return this.placeEntity(it, here, stopped);
    if (!REPLACEABLE.test(here.name)) fail(`occupied: ${here.name} is at ${pos.x} ${pos.y} ${pos.z} already`);
    await this.walkInReach(pos, stopped);
    // not inside our own body (feet and head cells): a player steps out of the way first
    const solid = placesSolid(bot, it.name);
    const inSelf = () => { const me = bot.entity.position; return solid && Math.abs(pos.x + 0.5 - me.x) < 0.8 && Math.abs(pos.z + 0.5 - me.z) < 0.8 && pos.y + 1 > me.y && pos.y < me.y + 1.8; };
    if (inSelf()) await this.stepAside(pos, stopped);
    let eye = eyeOf(bot);
    if (inSelf()) fail('would_place_in_self');
    // a solid neighbour whose face towards `pos` we can see
    const faces: Array<[number, number, number]> = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
    const support = (e: Vec3): { ref: Block; face: Vec3 } | null => {
      for (const [dx, dy, dz] of faces) {
        const n = bot.blockAt(pos.offset(dx, dy, dz));
        if (!n || n.boundingBox !== 'block') continue;
        const f = new Vec3(-dx, -dy, -dz);
        const facePt = n.position.offset(0.5 + f.x * 0.5, 0.5 + f.y * 0.5, 0.5 + f.z * 0.5);
        if ((facePt.x - e.x) * f.x + (facePt.y - e.y) * f.y + (facePt.z - e.z) * f.z >= 0) continue; // faces away from us
        return { ref: n, face: f };
      }
      return null;
    };
    const facePoint = (s: { ref: Block; face: Vec3 }) => s.ref.position.offset(0.5 + s.face.x * 0.5, 0.5 + s.face.y * 0.5, 0.5 + s.face.z * 0.5);
    const placeOn = (s: { ref: Block; face: Vec3 }) => this.placeOn(s.ref, s.face);
    let sup = support(eye);
    // below us and out of sight (the bottom of a hole): step up to its edge and look down into it
    if (pos.y < eye.y - 1 && (!sup || !lineOfSight(bot, eye, pos)) && !stopped()) {
      await walkTo(bot, this.loco, new Vec3(pos.x + 0.5, bot.entity.position.y, pos.z + 0.5), { range: 1.4, xz: true, maxTicks: 400, cancelled: stopped });
      eye = eyeOf(bot);
      sup = support(eye);
    }
    // the only support is the top of a block just above eye level (stacking a pillar): jump and
    // place at the top of the jump, as a player does
    const below = bot.blockAt(pos.offset(0, -1, 0));
    const jumpPlace = !sup && bot.entity.onGround && below?.boundingBox === 'block' && pos.y > eye.y && pos.y <= eye.y + 1.1;
    if (!sup && !jumpPlace) fail(below?.boundingBox === 'block' && pos.y > eye.y + 1.1 ? 'too_high' : 'nothing_to_place_against');
    if (!jumpPlace && !lineOfSight(bot, eye, pos)) fail('not_in_sight');
    if (bot.heldItem?.type !== it.type) await bot.equip(it, 'hand');
    if (jumpPlace) {
      const top = { ref: below!, face: new Vec3(0, 1, 0) };
      await this.aim(facePoint(top), stopped);
      const jump = (on: boolean) => this.jump(on);
      jump(true);
      try {
        for (let i = 0; i < 10 && eyeOf(bot).y <= pos.y + 0.1 && !stopped(); i++) await this.ticksPass(1);
      } finally { jump(false); }
      if (eyeOf(bot).y <= pos.y + 0.1) fail('nothing_to_place_against');
      bot.lookAt(facePoint(top), true);
      await placeOn(top);
    } else {
      await this.aim(facePoint(sup!), stopped);
      await placeOn(sup!);
    }
    this.o.onWork?.({ kind: 'placed', block: it.name, pos: [pos.x, pos.y, pos.z] });
  }

  /**
   * Raw input, frame by frame (A11 "input combinations"): each frame holds its movement keys,
   * points the camera (tracking an entity), clicks attack on its first tick and holds use, for its
   * ticks or until its condition. Keys go through locomotion's `drive` (the fall guard stays on),
   * the camera through its spring, as for every other step. Riding: the `keys` step steers.
   */
  private async input(frames: Frame[], stopped: () => boolean): Promise<void> {
    const bot = this.bot, loco = this.loco;
    if (!loco.drive || vehicleOf(bot)) fail('unsupported');
    // the camera: a point a frame's look or turn names, else where the last frame (or we) faced
    const ahead = (yaw: number, pitch: number) => () => eyeOf(bot).plus(facing(yaw, pitch).scaled(8));
    let aim: () => Vec3 = ahead(180 - (bot.entity.yaw * 180) / Math.PI, (-bot.entity.pitch * 180) / Math.PI);
    let held: 'item' | null = null; // the right button held on an item (a bow, a shield, food)
    const letGo = () => { if (held) { try { bot.deactivateItem(); } catch { /* not using */ } held = null; this.using = false; } };
    try {
      for (const f of frames) {
        if (stopped()) return;
        loco.drive!(Object.fromEntries(f.keys.map((k) => [k, true])));
        if (f.look) {
          // not seen as its frame starts: fail; gone later (the arrow killed it): the camera stays where it was
          const t = f.look;
          let off = (this.aimPoint(t) ?? fail('target_not_seen')).minus(eyeOf(bot));
          aim = () => { const q = this.aimPoint(t); if (q) { off = q.minus(eyeOf(bot)); return q; } return eyeOf(bot).plus(off); };
        }
        else if (f.turn) aim = ahead(f.turn.yaw, f.turn.pitch);
        // a splash or lingering potion carries about 6 blocks
        if (f.use && !held && f.look && /^(splash|lingering)_potion$/.test(bot.heldItem?.name ?? '')) {
          const q = this.targetPoint(f.look), d = q ? Math.hypot(q.x - bot.entity.position.x, q.z - bot.entity.position.z) : 0;
          if (d > 6.5) fail(`too far to throw it, ${d.toFixed(1)} blocks: it carries about 6, so throw from about 6 blocks off (approach it to distance 6)`);
        }
        // a click (or letting go of a drawn bow or a trident) under a new look goes where the camera
        // got to, so it waits for the camera to get there first, as a player aims and then clicks
        // in the air (a jump, a fall, a glide) there is no time to wait: a rocket after the jump would go off on landing
        const settle = () => (f.look || f.turn ? this.aim(aim, stopped, bot.entity.onGround ? 12 : 1, SETTLE) : Promise.resolve());
        if (!f.use) { if (held) await settle(); letGo(); }
        for (let i = 0; i < f.ticks && !stopped(); i++) {
          if (f.until && this.test(f.until)) break;
          loco.lookAt?.(aim());
          if (i === 0 && (f.attack || (f.use && !held))) await settle();
          // jump pressed in the air with an elytra on opens the wings, as the vanilla client does
          if (i === 0 && f.keys.includes('jump') && !bot.entity.onGround && bot.inventory.slots[bot.getEquipmentDestSlot('torso')]?.name === 'elytra' && !(bot.entity as unknown as { elytraFlying?: boolean }).elytraFlying) openWings(bot);
          if (i === 0 && f.attack) {
            const looked = f.look && !('pos' in f.look) ? this.entity(f.look) : null;
            const ent = looked ?? bot.entityAtCursor(ENTITY_REACH);
            if (ent?.type === 'player') fail('wont_attack_players');
            if (ent && this.entityDist(ent) <= ENTITY_REACH) bot.attack(ent); else bot.swingArm('right');
          }
          if (f.use) this.useTick(f.offhand, f.keys.includes('sneak'), i, () => { if (!held) { if (!f.offhand) this.splashCheck(); bot.activateItem(f.offhand); held = 'item'; this.using = true; } });
          await this.ticksPass(1);
        }
      }
    } finally { letGo(); loco.drive!(null); }
  }

  /**
   * One tick of a held right button: a block in hand goes against the block face under the
   * crosshair every 4 ticks (the vanilla repeat), when the cell beside that face is free and not
   * where we stand; anything else is used (`useItem`, once while held).
   */
  private useTick(offhand: boolean, sneaking: boolean, i: number, useItem: () => void): void {
    const bot = this.bot;
    const it = offhand ? bot.inventory.slots[45] : bot.heldItem;
    if (!it || !bot.registry.blocksByName[it.name]) { useItem(); return; }
    if (i % 4 !== 0) return;
    // the crosshair from the eye: 1.27 up crouched (mineflayer's cursor keeps 1.62; the fall guard can let go of the key for a tick at an edge)
    const eye = bot.entity.position.offset(0, sneaking ? 1.27 : EYE, 0);
    const dir = facing(180 - (bot.entity.yaw * 180) / Math.PI, (-bot.entity.pitch * 180) / Math.PI);
    const ref = (bot.world as unknown as { raycast(from: Vec3, dir: Vec3, range: number): (Block & { face?: number }) | null }).raycast(eye, dir, 4.5);
    if (!ref || ref.face === undefined) return;
    const face = FACES[ref.face]!, cell = ref.position.plus(face), there = bot.blockAt(cell);
    if (there && there.boundingBox !== 'empty') return;
    // not into our own body (0.6 wide, 1.8 tall): the server refuses it
    const me = bot.entity.position;
    if (me.x + 0.3 > cell.x && me.x - 0.3 < cell.x + 1 && me.z + 0.3 > cell.z && me.z - 0.3 < cell.z + 1 && me.y + 1.8 > cell.y && me.y < cell.y + 1) return;
    const name = it.name;
    void this.placeOn(ref, face).then(() => this.o.onWork?.({ kind: 'placed', block: name, pos: [cell.x, cell.y, cell.z] }), () => { /* refused: the next repeat tries again */ });
  }

  private placeOn(ref: Block, face: Vec3): Promise<void> {
    return (this.bot as unknown as { _placeBlockWithOptions(b: Block, f: Vec3, o: object): Promise<void> })._placeBlockWithOptions(ref, face, { forceLook: 'ignore', swingArm: 'right' });
  }

  private jump(on: boolean): void {
    if (this.loco.drive) this.loco.drive(on ? { jump: true } : null); else this.bot.setControlState('jump', on);
  }

  /**
   * Wall in where we stand, as a player does for the night: from the middle of our cell, a block in
   * each open cell beside our feet, then beside our head, then over our head. The roof needs a
   * side to go against: if none is there, one goes on top of a wall block first (by jumping).
   * Whatever a cell holds that a block can't replace (a flower, a torch) is broken first. Fails
   * listing the cells it couldn't fill and why, with the ones it could filled.
   */
  private async enclose(itemName: string | null, stopped: () => boolean): Promise<void> {
    const bot = this.bot;
    this.loco.stop();
    for (let i = 0; i < 30 && !bot.entity.onGround && !stopped(); i++) await this.ticksPass(1);
    const cell = bot.entity.position.floored();
    const item = itemName ?? bot.inventory.items().filter((i) => BUILDING.test(i.name)).sort((a, b) => countOf(inventory(bot), b.name) - countOf(inventory(bot), a.name))[0]?.name
      ?? fail('no_blocks: carry cobblestone, dirt, planks or another full block to wall in with');
    // in the middle of our cell, a block beside us can't overlap our box (place would step aside)
    await walkTo(bot, this.loco, cell.offset(0.5, 0, 0.5), { range: 0.12, maxTicks: 40, cancelled: stopped });
    const solid = (v: Vec3) => bot.blockAt(v)?.boundingBox === 'block';
    const sides = [[1, 0, 'east'], [-1, 0, 'west'], [0, 1, 'south'], [0, -1, 'north']] as const;
    const missed: string[] = [];
    const fill = async (v: Vec3, what: string): Promise<boolean> => {
      if (solid(v) || stopped()) return true;
      // after the jump that put up the roof's support: land first, or the roof would go in our head
      for (let i = 0; i < 30 && !bot.entity.onGround && !stopped(); i++) await this.ticksPass(1);
      if (!this.item(item)) { missed.push(`${what} (no ${item} left)`); return false; }
      try {
        const b = bot.blockAt(v);
        if (b && !REPLACEABLE.test(b.name) && (b as unknown as { diggable?: boolean }).diggable !== false) {
          // what fills the cell is someone's (a torch, a pressure plate): leave the gap rather than break it
          const why = builtReason(bot, v);
          if (why) { missed.push(`${what} ${v.x} ${v.y} ${v.z} (${b.name}: ${why})`); return false; }
          await bot.dig(b, 'ignore');
        }
        await this.place(item, v, stopped);
        return true;
      } catch (err) {
        missed.push(`${what} ${v.x} ${v.y} ${v.z} (${(err as Error).message})`);
        return false;
      }
    };
    // twice: a cell that failed once (a hand not yet holding the block, a head cell whose feet cell
    // below it failed) usually goes on the second pass; only the second pass's misses are reported
    for (const pass of [1, 2]) {
      if (pass === 2) { if (!missed.length) break; missed.length = 0; }
      for (const dy of [0, 1]) for (const [dx, dz, name] of sides) await fill(cell.offset(dx, dy, dz), `${name} ${dy ? 'head' : 'feet'}`);
    }
    const roof = cell.offset(0, 2, 0);
    if (!solid(roof) && !stopped()) {
      if (!sides.some(([dx, dz]) => solid(roof.offset(dx, 0, dz)))) {
        const side = sides.find(([dx, dz]) => solid(cell.offset(dx, 1, dz)));
        if (side) await fill(roof.offset(side[0], 0, side[1]), 'roof support');
      }
      await fill(roof, 'roof');
    }
    if (stopped()) return;
    if (missed.length) fail(`not_enclosed: ${missed.join('; ')}`);
  }

  /** tower up: jump, and once our feet clear the cell we stood in, place the block in it (on the top of the one below) */
  private async pillar(itemName: string, height: number, stopped: () => boolean): Promise<void> {
    const bot = this.bot;
    const landed = async () => { for (let i = 0; i < 30 && !bot.entity.onGround && !stopped(); i++) await this.ticksPass(1); };
    this.loco.stop();
    for (let n = 0; n < height && !stopped(); n++) {
      const it = this.item(itemName) ?? fail(`no_${itemName}`);
      await landed();
      await this.centreOnFooting(stopped);
      const cell = bot.entity.position.floored();
      const below = bot.blockAt(cell.offset(0, -1, 0));
      if (below?.boundingBox !== 'block') fail('nothing_to_place_against');
      const here = bot.blockAt(cell);
      if (here && (/^(water|lava)$/.test(here.name) || !REPLACEABLE.test(here.name))) fail(`occupied: ${here.name} is where you stand`);
      const roof = bot.blockAt(cell.offset(0, 2, 0));
      if (roof?.boundingBox === 'block') fail(`no_headroom: ${roof.name} just above your head at ${cell.x} ${cell.y + 2} ${cell.z}`);
      if (bot.heldItem?.type !== it.type) await bot.equip(it, 'hand');
      const top = below!.position.offset(0.5, 1, 0.5);
      await this.aim(top, stopped, 20);
      this.jump(true);
      try {
        for (let i = 0; i < 12 && bot.entity.position.y < cell.y + 1.02 && !stopped(); i++) await this.ticksPass(1);
      } finally { this.jump(false); }
      if (stopped()) return;
      if (bot.entity.position.y < cell.y + 1.0) fail('jump_failed');
      bot.lookAt(top, true);
      await this.placeOn(below!, new Vec3(0, 1, 0));
      await landed();
      if (bot.blockAt(cell)?.boundingBox !== 'block') fail('place_failed');
      this.o.onWork?.({ kind: 'placed', block: it.name, pos: [cell.x, cell.y, cell.z] });
    }
  }

  /** standing over an edge (the block under our middle is air): step to the middle of the block we stand on */
  private async centreOnFooting(stopped: () => boolean): Promise<void> {
    const bot = this.bot, me = bot.entity.position, y = Math.floor(me.y - 0.01);
    const solid = (x: number, z: number) => bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)))?.boundingBox === 'block';
    if (solid(me.x, me.z)) return;
    const feet = [[-0.3, -0.3], [-0.3, 0.3], [0.3, -0.3], [0.3, 0.3]].map(([dx, dz]) => new Vec3(Math.floor(me.x + dx!) + 0.5, me.y, Math.floor(me.z + dz!) + 0.5)).filter((c) => solid(c.x, c.z));
    const to = feet.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    if (to) await walkTo(bot, this.loco, to, { range: 0.25, maxTicks: 60, cancelled: stopped });
  }

  /** step off the cell `pos` (to place a block there): onto a free neighbouring spot with ground under it */
  private async stepAside(pos: Vec3, stopped: () => boolean): Promise<void> {
    const bot = this.bot, me = bot.entity.position;
    const free = (v: Vec3) => bot.blockAt(v)?.boundingBox === 'empty' && bot.blockAt(v.offset(0, 1, 0))?.boundingBox === 'empty' && bot.blockAt(v.offset(0, -1, 0))?.boundingBox === 'block';
    const spots = ([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const)
      .map(([dx, dz]) => new Vec3(pos.x + dx, Math.floor(me.y), pos.z + dz)).filter(free)
      .sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(me) - b.offset(0.5, 0, 0.5).distanceTo(me));
    if (spots[0]) await walkTo(bot, this.loco, spots[0].offset(0.5, 0, 0.5), { range: 0.2, maxTicks: 80, cancelled: stopped }); // within 0.3 of the middle our box still overlaps `pos`
  }
}
