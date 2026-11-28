/**
 * Player-built blocks (ROADMAP A6 "Never breaks player-built blocks as a side effect of a task"):
 * what gathering, tunnelling and walling in leave alone. Breaking one is only ever a deliberate
 * choice (a program's `mine` of that block), and that is logged with the reason.
 *
 * A block counts as someone's build, from what a player could legitimately know:
 *  - it saw a player place it (a block appearing in sight within reach of another player, not of
 *    itself), kept per world with who placed it and when;
 *  - its kind is made, not generated as terrain (planks, glass, cobblestone, doors, torches...);
 *  - it touches one of those (a log wall under a plank roof, the stone a torch is on), or, for logs,
 *    a log it is joined to does (every log of a log cabin, not only the ones by its door).
 * Its own placements (a crafting table it put down, a tunnel plug) are its own and don't count.
 * Limits: a build of natural blocks only (a dirt hut, a log pillar) it never saw being built is
 * not recognised; a generated structure with made blocks (a village, a mineshaft) is protected too.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import { lineOfSight } from '../tasks/gather.ts';
import { eyeOf } from './body.ts';

/** kinds a player makes: never terrain (generated structures have some of them too); moss carpets (pale gardens, lush caves) and smooth basalt (geodes) are terrain */
export const MADE = /^(?!(?:pale_)?moss_carpet$|smooth_basalt$)(?:.*(_planks|_slab|_stairs|_fence|_fence_gate|_wall|_door|_trapdoor|_pressure_plate|_button|_sign|_hanging_sign|_wool|_carpet|_concrete|_concrete_powder|_glazed_terracotta|_bricks|_bed|_banner|_shulker_box|_candle|_rail|_torch|_lantern|_glass|_glass_pane)$|(glass|glass_pane|tinted_glass|bricks|torch|wall_torch|lantern|soul_lantern|crafting_table|furnace|blast_furnace|smoker|chest|trapped_chest|barrel|ladder|bookshelf|chiseled_bookshelf|cobblestone|mossy_cobblestone|cobbled_deepslate|hay_block|rail|lever|redstone_wire|redstone_lamp|repeater|comparator|hopper|dispenser|dropper|observer|piston|sticky_piston|note_block|jukebox|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|cauldron|lectern|loom|stonecutter|grindstone|smithing_table|cartography_table|fletching_table|composter|beacon|end_rod|flower_pot|scaffolding|iron_bars|chain|campfire|soul_campfire|bell|target|candle|(iron|gold|diamond|emerald|lapis|redstone|copper|netherite|coal|raw_iron|raw_gold|raw_copper)_block)$|(stripped_|smooth_|polished_|chiseled_|cut_|potted_|waxed_))/;
/** the trunk kinds a build is made of whole (a log cabin's walls): joined logs share their build */
const TRUNK = /(_log|_wood|_stem|_hyphae)$/;
const JOINED_MAX = 64; // logs looked through for a made neighbour (a big natural tree is under this)
const GONE = /^(air|cave_air|void_air|water|lava|fire|soul_fire|bubble_column)$/;
const REACH = 5.5, SIGHT = 16, MAX = 20_000, SAVE_MS = 30_000;
const FACES: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** a block it saw placed: `placer` the player (or this agent), `by` the agent that saw it */
export interface Placed { block: string; pos: [number, number, number]; dim: string; at: number; placer: string; by: string }
const key = (dim: string, p: readonly number[]) => `${dim}|${p.join(',')}`;
const dimOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');

/**
 * Why the block at `p` is part of someone's build, or null. `look` reads the world; `placer(p)`
 * names who it saw place a block (null: nobody seen); `self` is this agent's name.
 */
export function buildReason(look: (p: Vec3) => { name: string } | null, p: Vec3, placer: (p: Vec3) => string | null, self: string): string | null {
  const name = look(p)?.name;
  if (!name || GONE.test(name)) return null;
  const by = placer(p);
  if (by === self) return null; // it put it there itself
  if (by) return `${by} placed it`;
  if (MADE.test(name)) return `${name} is made, not natural`;
  // a made block (or one a player placed) beside it, or beside a log it is joined to
  const madeNear = (q: Vec3): string | null => {
    for (const [dx, dy, dz] of FACES) {
      const n = q.offset(dx, dy, dz), nb = look(n)?.name, who = placer(n);
      if (!nb || GONE.test(nb) || who === self) continue;
      if (who) return `beside a block ${who} placed at ${n.x} ${n.y} ${n.z}`;
      if (MADE.test(nb)) return `beside ${nb} at ${n.x} ${n.y} ${n.z}`;
    }
    return null;
  };
  if (!TRUNK.test(name)) return madeNear(p);
  const seen = new Set([p.toString()]), queue = [p];
  while (queue.length && seen.size <= JOINED_MAX) {
    const q = queue.shift()!;
    const r = madeNear(q);
    if (r) return q.equals(p) ? r : `joined to a log ${r}`;
    for (const [dx, dy, dz] of FACES) {
      const n = q.offset(dx, dy, dz);
      if (seen.has(n.toString()) || !TRUNK.test(look(n)?.name ?? '')) continue;
      seen.add(n.toString()); queue.push(n);
    }
  }
  return null;
}

/** The blocks it saw placed, per world, and the reason a block is someone's build (`bot.built`). */
export class BuiltBlocks {
  private placed = new Map<string, Placed>();
  private dirty = false;
  private lastSave = 0;
  private off: () => void;

  constructor(private bot: Bot, readonly agent: string, private file: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}, private now: () => number = Date.now) {
    if (file && existsSync(file)) {
      try { for (const p of (JSON.parse(readFileSync(file, 'utf8')) as { placed?: Placed[] }).placed ?? []) this.placed.set(key(p.dim, p.pos), p); }
      catch (err) { log('built_unreadable', { message: (err as Error).message.slice(0, 120) }); }
    }
    const on = (old: Block | null, nw: Block | null) => this.update(old, nw);
    bot.on('blockUpdate', on as never);
    this.off = () => bot.removeListener('blockUpdate', on as never);
  }

  stop(): void { this.off(); this.save(true); }

  /** a block it placed itself (its work log): its own to take back */
  own(pos: readonly number[], block: string): void { this.put({ block, pos: [pos[0]!, pos[1]!, pos[2]!], dim: dimOf(this.bot), at: this.now(), placer: this.agent, by: this.agent }); }

  /** who it saw place the block at `p` (this agent's own name for its own), or null */
  placer(p: Vec3, dim = dimOf(this.bot)): string | null { return this.placed.get(key(dim, [p.x, p.y, p.z]))?.placer ?? null; }

  /** why the block at `p` is someone's build, or null (see `buildReason`) */
  why(p: Vec3): string | null {
    const dim = dimOf(this.bot);
    return buildReason((q) => this.bot.blockAt(q), p.floored(), (q) => this.placer(q, dim), this.agent);
  }

  list(dim?: string): Placed[] { return [...this.placed.values()].filter((p) => !dim || p.dim === dim); }

  private update(old: Block | null, nw: Block | null): void {
    if (!old || !nw || !this.bot.entity) return;
    const p = nw.position, dim = dimOf(this.bot);
    if (GONE.test(nw.name)) { if (this.placed.delete(key(dim, [p.x, p.y, p.z]))) this.dirty = true; return; }
    if (!GONE.test(old.name) || /_leaves$/.test(nw.name)) return; // changed in place (a door, a crop); leaves are a tree growing
    if (p.distanceTo(eyeOf(this.bot)) > SIGHT || !lineOfSight(this.bot, eyeOf(this.bot), p)) return;
    // whoever is within reach of it and nearest; nobody: the world did it (sand falling, a tree growing)
    const c = p.offset(0.5, 0.5, 0.5);
    let best: string | null = null, bd = REACH;
    for (const e of Object.values(this.bot.entities)) {
      if (e.type !== 'player') continue;
      const d = e.position.offset(0, 1.62, 0).distanceTo(c);
      if (d <= bd) { bd = d; best = e === this.bot.entity ? this.agent : e.username ?? null; }
    }
    if (!best) return;
    // its own: recorded from its work log (a teammate's block beside it isn't taken for its own)
    if (best === this.agent) return;
    this.put({ block: nw.name, pos: [p.x, p.y, p.z], dim, at: this.now(), placer: best, by: this.agent });
  }

  private put(rec: Placed): void {
    this.placed.delete(key(rec.dim, rec.pos));
    this.placed.set(key(rec.dim, rec.pos), rec);
    if (this.placed.size > MAX) this.placed.delete(this.placed.keys().next().value!);
    this.dirty = true;
    this.save();
  }

  save(force = false): void {
    if (!this.file || !this.dirty || (!force && this.now() - this.lastSave < SAVE_MS)) return;
    this.lastSave = this.now();
    this.dirty = false;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ placed: [...this.placed.values()] }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) { this.log('built_save_failed', { message: (err as Error).message.slice(0, 120) }); }
  }
}

/** why the block at `p` is someone's build (null: it isn't, as far as it knows); kinds alone when the bot keeps no record */
export function builtReason(bot: Bot, p: Vec3): string | null {
  const b = (bot as Bot & { built?: BuiltBlocks }).built;
  if (b) return b.why(p);
  return buildReason((q) => bot.blockAt(q), p.floored(), () => null, bot.username);
}
