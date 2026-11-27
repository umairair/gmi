/**
 * What the agent can see right now, compactly, for a model's decision: entities and the blocks a
 * player would interact with (containers, workstations, beds, doors...), only those in line of
 * sight, nearest first. Ids and positions here are what programs then refer to. Nothing out of
 * sight is included (no x-ray).
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { lineOfSight } from '../tasks/gather.ts';
import { Vec3 } from 'vec3';
import { blocksWithin, eyeOf } from './body.ts';

export const NOTABLE = /^(chest|trapped_chest|barrel|ender_chest|\w*shulker_box|crafting_table|furnace|blast_furnace|smoker|\w+_bed|\w+_door|\w+_trapdoor|\w+_fence_gate|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|lever|\w+_button|cauldron|composter|grindstone|stonecutter|smithing_table|loom|cartography_table|fletching_table|lectern|bell|jukebox|hopper|dispenser|dropper)$/;
export const CONTAINER = /^(chest|trapped_chest|barrel|\w*shulker_box|dispenser|dropper|hopper)$/;
/** the ground and plants a scene is made of; anything else in sight (a gold block, wool, a lamp, a fence) is worth naming */
export const TERRAIN = /^(air|cave_air|void_air|barrier|grass_block|dirt|coarse_dirt|podzol|mycelium|rooted_dirt|mud|dirt_path|farmland|stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|sand|red_sand|sandstone|red_sandstone|gravel|clay|water|lava|bubble_column|bedrock|snow|snow_block|ice|packed_ice|short_grass|tall_grass|fern|large_fern|\w+_leaves|vine|seagrass|tall_seagrass|kelp|kelp_plant|dead_bush|netherrack|moss_block|moss_carpet|glow_lichen|hanging_roots|sugar_cane|\w+_tulip|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|sunflower|lilac|rose_bush|peony|pointed_dripstone)$/;
const PER_KIND = 2;
const COMPASS = ['south', 'southwest', 'west', 'northwest', 'north', 'northeast', 'east', 'southeast'] as const;
/** which way an entity faces, as a player would read it (mineflayer yaw: 0 = north, counter-clockwise) */
export function facingOf(yaw: number): (typeof COMPASS)[number] {
  const mcDeg = ((-yaw * 180) / Math.PI + 180) % 360; // Minecraft yaw: 0 south, 90 west
  return COMPASS[Math.round(((mcDeg + 360) % 360) / 45) % 8]!;
}

export interface SeenEntity { id: number; type: string; pos: [number, number, number]; dist: number; name?: string; facing?: string; looks?: string; holds?: string; wears?: string[] }

/** what a player or mob visibly holds and wears (a skeleton's bow, a player's armour): mineflayer's equipment slots 0 hand, 1 off hand, 2-5 boots to helmet */
export function equipmentOf(e: Bot['entity']): { holds?: string; off_hand?: string; wears?: string[] } {
  const eq = (e as unknown as { equipment?: Array<{ name: string } | null | undefined> }).equipment ?? [];
  const wears = eq.slice(2, 6).filter((x): x is { name: string } => !!x).map((x) => x.name);
  return { ...(eq[0] ? { holds: eq[0].name } : {}), ...(eq[1] ? { off_hand: eq[1].name } : {}), ...(wears.length ? { wears } : {}) };
}

const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const HORSE = ['white', 'creamy', 'chestnut', 'brown', 'black', 'gray', 'dark_brown'];
/** variants that are a fixed list in the game, not a registry the server syncs (by the metadata's index) */
const FIXED_VARIANTS: Record<string, string[]> = {
  axolotl: ['lucy (pink)', 'wild (brown)', 'gold', 'cyan', 'blue'],
  parrot: ['red', 'blue', 'green', 'cyan', 'gray'],
  llama: ['creamy', 'white', 'brown', 'gray'], trader_llama: ['creamy', 'white', 'brown', 'gray'],
};
/** the villager_profession registry in id order (built in, not synced) */
const PROFESSIONS = ['none', 'armorer', 'butcher', 'cartographer', 'cleric', 'farmer', 'fisherman', 'fletcher', 'leatherworker', 'librarian', 'mason', 'nitwit', 'shepherd', 'toolsmith', 'weaponsmith'];
/** the server's synced registries (cat and wolf variants, biomes, enchantments...) by bot: entry names in id order */
const SYNCED = new WeakMap<Bot, Map<string, string[]>>();
/** Keep the server's synced registries (call once, before login): what a cat looks like, a biome or an enchantment is an index into them. */
export function watchVariants(bot: Bot): void {
  const m = new Map<string, string[]>();
  SYNCED.set(bot, m);
  (bot as unknown as { _client: { on(e: string, f: (p: { id: string; entries: Array<{ key: string }> }) => void): void } })._client.on('registry_data', (p) => {
    m.set(p.id.replace('minecraft:', ''), p.entries.map((e) => e.key.replace('minecraft:', '')));
  });
}
/** an entry of a synced registry by id ("worldgen/biome", "enchantment"), when the server sent it */
export function syncedName(bot: Bot, registry: string, id: number): string | undefined { return SYNCED.get(bot)?.get(registry)?.[id]; }
/** what tells this one apart from others of its kind at a glance: a villager's job, a sheep's or horse's colour, a cat's coat */
export function looksOf(bot: Bot, e: Bot['entity']): string | undefined {
  const keys = (bot.registry.entitiesByName[e.name ?? ''] as unknown as { metadataKeys?: string[] } | undefined)?.metadataKeys ?? [];
  const md = (k: string): unknown => { const i = keys.indexOf(k); return i < 0 ? undefined : (e.metadata as unknown[])[i]; };
  const out: string[] = [];
  if (md('baby') === true) out.push('baby');
  const vd = md('villager_data') as { villagerProfession?: number; profession?: number } | undefined;
  const prof = vd?.villagerProfession ?? vd?.profession;
  if (typeof prof === 'number' && PROFESSIONS[prof] && prof > 0) out.push(PROFESSIONS[prof]!);
  const wool = md('wool');
  if (typeof wool === 'number') out.push(`${COLOURS[wool & 15]}${wool & 16 ? ' (sheared)' : ''}`);
  const hv = md('type_variant');
  if (typeof hv === 'number' && e.name === 'horse') out.push(HORSE[hv & 0xff] ?? `variant ${hv}`);
  const v = md('variant');
  if (typeof v === 'number') { const name = FIXED_VARIANTS[e.name ?? '']?.[v] ?? syncedName(bot, `${e.name ?? ''}_variant`, v); if (name) out.push(name); }
  const collar = md('collar_color');
  if (typeof collar === 'number' && md('owneruuid')) out.push(`${COLOURS[collar]} collar`);
  return out.length ? out.join(', ') : undefined;
}
export interface SeenBlock {
  block: string; pos: [number, number, number]; dist: number; next_to?: string[];
  /** more of this kind in sight than listed (a wall, a floor, a pillar): how many and how far they reach, and for a flat one the empty cells inside it (a gap) */
  count?: number; x_range?: [number, number]; y_range?: [number, number]; z_range?: [number, number]; gaps?: Array<[number, number, number]>;
  /** a container we have had open: what its slots held when we closed it (a player remembers what they put in a furnace) */
  holds?: string;
  /** a chest's facing, and for a single one where another chest joins it into a double */
  chest?: string;
}

/** A chest joins a single chest beside it, left or right of its front (not behind or in front), placed facing the same way. */
export function chestNote(b: { name: string; position: Vec3; getProperties(): Record<string, unknown> }): string | undefined {
  if (b.name !== 'chest' && b.name !== 'trapped_chest') return undefined;
  const { facing, type } = b.getProperties() as { facing?: string; type?: string };
  if (!facing) return undefined;
  if (type && type !== 'single') return `double chest (${type} half), facing ${facing}`;
  const p = b.position, side = facing === 'north' || facing === 'south' ? [[1, 0, 0], [-1, 0, 0]] : [[0, 0, 1], [0, 0, -1]];
  const cells = side.map(([dx, dy, dz]) => `[${p.x + dx!}, ${p.y + dy!}, ${p.z + dz!}]`);
  return `single, facing ${facing}; a chest placed at ${cells.join(' or ')} (beside it, facing the same way) joins it into a double`;
}

/** per agent: what each container held when it last closed its window (pos -> block, slots, time); only what it saw itself */
const contentsSeen = new WeakMap<Bot, Map<string, { block: string; slots: string; t: number }>>();
export function rememberContents(bot: Bot, pos: Vec3, slots: string): void {
  let m = contentsSeen.get(bot);
  if (!m) contentsSeen.set(bot, (m = new Map()));
  m.delete(pos.toString()); m.set(pos.toString(), { block: bot.blockAt(pos)?.name ?? '', slots, t: Date.now() });
  if (m.size > 64) m.delete(m.keys().next().value!);
}

/** what a container held when it last closed it, while the same block stands there */
export function contentsAt(bot: Bot, pos: Vec3): { slots: string; t: number } | undefined {
  const h = contentsSeen.get(bot)?.get(pos.toString());
  return h && h.block === bot.blockAt(pos)?.name ? h : undefined;
}

/** forget every container's remembered contents */
export function forgetContents(bot: Bot): void { contentsSeen.delete(bot); }

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Visible blocks matching `names` within `range`, nearest first; `perKind` caps each block name (a fence is two entries, not twenty). */
export function visibleBlocks(bot: Bot, names: RegExp | ((name: string) => boolean), range = 16, max = 10, perKind = Infinity): Block[] {
  const eye = eyeOf(bot);
  const match = typeof names === 'function' ? names : (n: string) => names.test(n);
  const found = blocksWithin(bot, match, range, max * 20).sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye));
  const out: Block[] = [], kinds = new Map<string, number>(), passed: Block[] = [];
  // a kind capped at a few: one from each separate thing first (two log posts, not the two logs of the nearer post)
  const touches = (b: Block) => out.some((o) => o.name === b.name && Math.max(Math.abs(o.position.x - b.position.x), Math.abs(o.position.y - b.position.y), Math.abs(o.position.z - b.position.z)) <= 1);
  for (const p of found) {
    const b = bot.blockAt(p);
    if (!b || (kinds.get(b.name) ?? 0) >= perKind || !lineOfSight(bot, eye, p)) continue;
    if (perKind !== Infinity && touches(b)) { passed.push(b); continue; }
    kinds.set(b.name, (kinds.get(b.name) ?? 0) + 1);
    out.push(b);
    if (out.length >= max) return out;
  }
  for (const b of passed) {
    if (out.length >= max) break;
    if ((kinds.get(b.name) ?? 0) >= perKind) continue;
    kinds.set(b.name, (kinds.get(b.name) ?? 0) + 1);
    out.push(b);
  }
  return out.sort((a, b) => a.position.distanceTo(eye) - b.position.distanceTo(eye));
}
const standsOut = (name: string) => !TERRAIN.test(name) && !NOTABLE.test(name);

/** a crop's ripe age (the block's `age` at full growth) */
const RIPE: Record<string, number> = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3, nether_wart: 3, sweet_berry_bush: 3, cocoa: 2 };
const LIQUID = /^(water|lava)$/;
export interface GroundPatch { block: string; y: number; at: Array<[number, number, number]>; count?: number; island?: Array<[number, number, number]>; x_range?: [number, number]; z_range?: [number, number]; ripe?: boolean; depth?: number; raised?: number }
export interface Ground { level_y: number; mostly: string; other: GroundPatch[] }

/**
 * The ground around us as a player sees it: what it mostly is at our level, and the patches that
 * differ (water, a hole and how deep, dirt among grass, farmland, a raised bit), plus what grows on it
 * (crops with whether they are ripe, saplings). Only columns whose top shows from our eyes (no x-ray).
 */
export function groundAround(bot: Bot, radius = 10, maxPatches = 8): Ground {
  const eye = eyeOf(bot), me = bot.entity.position.floored(), level = me.y - 1;
  const cols = new Map<string, { name: string; y: number; at: Array<[number, number, number]>; ripe?: boolean; d: number }>();
  const add = (name: string, y: number, pos: [number, number, number], d: number, ripe?: boolean) => {
    const k = `${name}|${y}|${ripe ?? ''}`;
    const g = cols.get(k) ?? { name, y, at: [], ripe, d };
    g.at.push(pos); g.d = Math.min(g.d, d);
    cols.set(k, g);
  };
  const v = new Vec3(0, 0, 0);
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
    const d = Math.hypot(dx, dz);
    if (d > radius) continue;
    const x = me.x + dx, z = me.z + dz;
    let top: { name: string; y: number; ripe?: boolean } | null = null, surface: { name: string; y: number } | null = null;
    for (let y = level + 1; y >= level - 5; y--) {
      const b = bot.blockAt(v.set(x, y, z));
      if (!b) break;
      if (LIQUID.test(b.name) || (b.boundingBox === 'block' && (y <= level || TERRAIN.test(b.name)))) { surface = { name: b.name, y }; break; }
      // something growing on the ground (not grass and flowers, which are just ground)
      if (y === level + 1 && b.boundingBox === 'empty' && !TERRAIN.test(b.name) && b.name !== 'air' && !NOTABLE.test(b.name)) {
        const age = (b.getProperties() as { age?: number }).age;
        top = { name: b.name, y, ...(RIPE[b.name] !== undefined && age !== undefined ? { ripe: age >= RIPE[b.name]! } : {}) };
      }
    }
    // a raised column (a pillar, a hill, a tower of stone) shows by its top: climb to it
    if (surface && surface.y === level + 1) {
      for (let y = surface.y + 1; y <= level + 16; y++) {
        const b = bot.blockAt(v.set(x, y, z));
        if (!b || b.boundingBox !== 'block' || !TERRAIN.test(b.name)) break;
        surface = { name: b.name, y };
      }
    }
    const sy = surface?.y ?? level - 6;
    // a hole shows by its opening even when its bottom is out of sight; a raised column by any part of it
    // (a pillar under a cap: its top is hidden from below, its side is not)
    const shows = (y: number) => lineOfSight(bot, eye, new Vec3(x, y, z));
    let seen = shows(sy) || (sy < level && shows(level));
    for (let y = sy - 1; !seen && y > level; y--) seen = shows(y);
    if (!seen) continue;
    add(surface?.name ?? 'deep_hole', sy, [x, sy, z], d);
    if (top) add(top.name, top.y, [x, top.y, z], d, top.ripe);
  }
  // what most of it is at our level
  let mostly = '', most = -1;
  for (const g of cols.values()) if (g.y === level && !LIQUID.test(g.name) && g.at.length > most) { most = g.at.length; mostly = g.name; }
  const seenXZ = new Set([...cols.values()].flatMap((g) => g.at.map(([x, , z]) => `${x},${z}`)));
  const other = [...cols.values()].filter((g) => !(g.y === level && g.name === mostly)).sort((a, b) => a.d - b.d).slice(0, maxPatches).map((g): GroundPatch => ({
    block: g.name, y: g.y,
    at: g.at.sort((a, b) => Math.hypot(a[0] - me.x, a[2] - me.z) - Math.hypot(b[0] - me.x, b[2] - me.z)).slice(0, 12),
    // a big patch (a pond, a field): how far it reaches, as only the nearest cells are listed
    ...(g.at.length > 12 ? { count: g.at.length, x_range: [Math.min(...g.at.map((q) => q[0])), Math.max(...g.at.map((q) => q[0]))], z_range: [Math.min(...g.at.map((q) => q[2])), Math.max(...g.at.map((q) => q[2]))] } : {}),
    ...(LIQUID.test(g.name) ? islandsIn(g.at, seenXZ) : {}),
    ...(g.ripe !== undefined ? { ripe: g.ripe } : {}),
    ...(g.y < level && !LIQUID.test(g.name) ? { depth: level - g.y } : {}),
    ...(g.y > level && TERRAIN.test(g.name) ? { raised: g.y - level } : {}),
  }));
  return { level_y: level, mostly, other };
}

/** dry cells a pond surrounds (an island: not joined to the shore through dry cells inside the pond's extent; only cells we saw), up to 8 */
function islandsIn(at: Array<[number, number, number]>, seen: ReadonlySet<string>): { island?: Array<[number, number, number]> } {
  if (at.length < 8) return {};
  const wet = new Set(at.map(([x, , z]) => `${x},${z}`)), y = at[0]![1];
  const xs = at.map((q) => q[0]), zs = at.map((q) => q[2]), [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  // flood the dry cells from the extent's edge; the dry cells it doesn't reach are islands
  const out = new Set<string>(), queue: Array<[number, number]> = [];
  for (let x = x0 - 1; x <= x1 + 1; x++) for (let z = z0 - 1; z <= z1 + 1; z++) if (x < x0 || x > x1 || z < z0 || z > z1) { out.add(`${x},${z}`); queue.push([x, z]); }
  while (queue.length) {
    const [x, z] = queue.shift()!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const k = `${x + dx},${z + dz}`;
      if (x + dx < x0 || x + dx > x1 || z + dz < z0 || z + dz > z1 || out.has(k) || wet.has(k)) continue;
      out.add(k); queue.push([x + dx, z + dz]);
    }
  }
  const island: Array<[number, number, number]> = [];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (!wet.has(`${x},${z}`) && !out.has(`${x},${z}`) && seen.has(`${x},${z}`) && island.length < 8) island.push([x, y, z]);
  return island.length ? { island } : {};
}

/** Entities and notable blocks in sight. */
export function perceive(bot: Bot, o: { isDead?: (id: number) => boolean; range?: number; max?: number; blocks?: boolean; kinds?: ReadonlySet<string> } = {}): { entities: SeenEntity[]; blocks: SeenBlock[]; ground?: Ground } {
  const range = o.range ?? 24, max = o.max ?? 10;
  const eye = eyeOf(bot), me = bot.entity.position;
  const entities: SeenEntity[] = [];
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || o.isDead?.(e.id) || (o.kinds && !o.kinds.has(e.type))) continue;
    const d = e.position.distanceTo(me);
    if (d > range) continue;
    const mid = e.position.offset(0, ((e as unknown as { height?: number }).height ?? 1) / 2, 0).floored();
    if (!lineOfSight(bot, eye, mid)) continue;
    const type = e.type === 'player' ? 'player' : e.name ?? 'unknown';
    const item = e.name === 'item' ? (e.getDroppedItem?.()?.name ?? undefined) : undefined;
    // a crouching player is shorter (mineflayer sets the crouch height)
    const looks = item ? undefined : e.type === 'player' ? (((e as unknown as { height?: number }).height ?? 1.8) < 1.7 ? 'crouching' : undefined) : looksOf(bot, e);
    const { holds, wears } = item ? {} : equipmentOf(e);
    entities.push({ id: e.id, type, pos: [r1(e.position.x), r1(e.position.y), r1(e.position.z)], dist: r1(d), ...(e.type === 'player' ? { name: e.username, facing: facingOf(e.yaw) } : item ? { name: item } : {}), ...(looks ? { looks } : {}), ...(holds ? { holds } : {}), ...(wears ? { wears } : {}) });
  }
  entities.sort((a, b) => a.dist - b.dist);
  // what a player would interact with first (as far as it sees entities: "the spider by the chest"), then anything else that stands out from the ground
  const seen = o.blocks === false ? [] : [...visibleBlocks(bot, NOTABLE, range, max, 4), ...visibleBlocks(bot, standsOut, 16, max, PER_KIND)].slice(0, max + 4);
  // what stands beside what ("the chest by the crafting table"), among the blocks listed; and a
  // plain block built beside or on one, with where it is ("the stone next to the obsidian": stone
  // is ground, so never listed itself). Below our feet level is the ground, left out.
  const listed = new Set(seen.map((b) => b.position.toString()));
  const blocks = seen.map((b): SeenBlock => {
    const next = [...new Set(seen.filter((o) => o !== b && Math.max(Math.abs(o.position.x - b.position.x), Math.abs(o.position.y - b.position.y), Math.abs(o.position.z - b.position.z)) === 1).map((o) => o.name))];
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]] as const) {
      const q = b.position.offset(dx, dy, dz), n = bot.blockAt(q);
      if (!n || q.y < Math.floor(me.y) || listed.has(q.toString()) || n.boundingBox !== 'block' || !lineOfSight(bot, eye, q)) continue;
      next.push(`${n.name} at ${q.x} ${q.y} ${q.z}`);
    }
    // only while the same block stands there (a smoker broken and a stonecutter put in its place holds nothing)
    const held0 = contentsSeen.get(bot)?.get(b.position.toString()), held = held0?.block === b.name ? held0 : undefined;
    const holds = held ? `${held.slots} (when you last closed it, ${Math.round((Date.now() - held.t) / 1000)} s ago${/furnace|smoker/.test(b.name) ? '; it keeps cooking' : ''})` : undefined;
    const chest = chestNote(b);
    return { block: b.name, pos: [b.position.x, b.position.y, b.position.z], dist: r1(b.position.offset(0.5, 0.5, 0.5).distanceTo(eye)), ...(next.length ? { next_to: next } : {}), ...(holds ? { holds } : {}), ...(chest ? { chest } : {}) };
  });
  // a kind listed only by its first few blocks: what the rest of it in sight looks like
  const shown = new Map<string, number>();
  for (const b of blocks) shown.set(b.block, (shown.get(b.block) ?? 0) + 1);
  for (const [kind, n] of shown) {
    if (n < PER_KIND) continue;
    const inOne = new Set<string>();
    for (const first0 of blocks.filter((b) => b.block === kind)) {
    if (inOne.has(first0.pos.join())) continue;
    // the structure this listed one belongs to: same-kind blocks joined to it (faces and edges), capped
    const start = new Vec3(...first0.pos);
    const seenKeys = new Set([start.toString()]), queue = [start], all: Vec3[] = [];
    let joined = 1;
    while (queue.length && joined < 256) {
      const q = queue.shift()!;
      if (lineOfSight(bot, eye, q)) all.push(q);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const r = q.offset(dx, dy, dz), k = r.toString();
        if (seenKeys.has(k) || r.y < Math.floor(me.y) - 1 || r.distanceTo(eye) > 16) continue;
        seenKeys.add(k);
        if (bot.blockAt(r)?.name === kind) { queue.push(r); joined++; }
      }
      // across one or two empty cells in a line: a wall with a doorway-wide hole through it is still one wall
      for (const [ux, uy, uz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        for (let n = 2; n <= 3; n++) {
          if (bot.blockAt(q.offset(ux * (n - 1), uy * (n - 1), uz * (n - 1)))?.boundingBox !== 'empty') break;
          const r = q.offset(ux * n, uy * n, uz * n), k = r.toString();
          if (seenKeys.has(k) || r.y < Math.floor(me.y) - 1 || r.distanceTo(eye) > 16 || bot.blockAt(r)?.name !== kind) continue;
          seenKeys.add(k); queue.push(r); joined++; break;
        }
      }
    }
    for (const q of all) inOne.add([q.x, q.y, q.z].join());
    if (all.length <= 1 || (all.length <= n && blocks.filter((b) => b.block === kind).every((b) => inOne.has(b.pos.join())))) continue;
    const span = (k: 'x' | 'y' | 'z'): [number, number] => [Math.min(...all.map((q) => q[k])), Math.max(...all.map((q) => q[k]))];
    const [x, y, z] = [span('x'), span('y'), span('z')];
    const first = first0;
    Object.assign(first, { count: all.length, x_range: x, y_range: y, z_range: z });
    // a flat thing (one block thick): the cells inside its outline that are empty, as a player sees a gap in a wall or a floor
    const dims = [x, y, z].map(([a, b]) => b - a + 1);
    if (dims.some((d) => d === 1) && dims[0]! * dims[1]! * dims[2]! <= 128) {
      const gaps: Array<[number, number, number]> = [];
      for (let i = x[0]; i <= x[1]; i++) for (let j = y[0]; j <= y[1]; j++) for (let k = z[0]; k <= z[1]; k++) {
        const c = bot.blockAt(new Vec3(i, j, k));
        if (c && c.boundingBox === 'empty' && gaps.length < 12) gaps.push([i, j, k]);
      }
      if (gaps.length) first.gaps = gaps;
    }
    }
  }
  return { entities: entities.slice(0, max), blocks, ...(o.blocks === false ? {} : { ground: groundAround(bot) }) };
}
