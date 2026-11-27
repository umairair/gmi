/**
 * What the agent can see right now, compactly, for a model's decision: entities and the blocks a
 * player would interact with (containers, workstations, beds, doors...), only those in line of
 * sight, nearest first. Ids and positions here are what programs then refer to. Nothing out of
 * sight is included (no x-ray).
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { lineOfSight } from '../tasks/gather.ts';
import { blocksWithin, eyeOf } from './body.ts';

export const NOTABLE = /^(chest|trapped_chest|barrel|ender_chest|\w*shulker_box|crafting_table|furnace|blast_furnace|smoker|\w+_bed|\w+_door|\w+_trapdoor|\w+_fence_gate|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|lever|\w+_button|cauldron|composter|grindstone|stonecutter|smithing_table|loom|cartography_table|fletching_table|lectern|bell|jukebox|hopper|dispenser|dropper)$/;
export const CONTAINER = /^(chest|trapped_chest|barrel|\w*shulker_box)$/;
/** the ground and plants a scene is made of; anything else in sight (a gold block, wool, a lamp, a fence) is worth naming */
export const TERRAIN = /^(air|cave_air|void_air|barrier|grass_block|dirt|coarse_dirt|podzol|mycelium|rooted_dirt|mud|dirt_path|farmland|stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|sand|red_sand|sandstone|red_sandstone|gravel|clay|water|lava|bubble_column|bedrock|snow|snow_block|ice|packed_ice|short_grass|tall_grass|fern|large_fern|\w+_leaves|vine|seagrass|tall_seagrass|kelp|kelp_plant|dead_bush|netherrack|moss_block|moss_carpet|glow_lichen|hanging_roots|sugar_cane|\w+_tulip|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|sunflower|lilac|rose_bush|peony|pointed_dripstone)$/;
const PER_KIND = 2;
const COMPASS = ['south', 'southwest', 'west', 'northwest', 'north', 'northeast', 'east', 'southeast'] as const;
/** which way an entity faces, as a player would read it (mineflayer yaw: 0 = north, counter-clockwise) */
export function facingOf(yaw: number): (typeof COMPASS)[number] {
  const mcDeg = ((-yaw * 180) / Math.PI + 180) % 360; // Minecraft yaw: 0 south, 90 west
  return COMPASS[Math.round(((mcDeg + 360) % 360) / 45) % 8]!;
}

export interface SeenEntity { id: number; type: string; pos: [number, number, number]; dist: number; name?: string; facing?: string; looks?: string }

const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const HORSE = ['white', 'creamy', 'chestnut', 'brown', 'black', 'gray', 'dark_brown'];
/** the villager_profession registry in id order (built in, not synced) */
const PROFESSIONS = ['none', 'armorer', 'butcher', 'cartographer', 'cleric', 'farmer', 'fisherman', 'fletcher', 'leatherworker', 'librarian', 'mason', 'nitwit', 'shepherd', 'toolsmith', 'weaponsmith'];
/** data-driven variant registries (cat, wolf, frog, pig, cow, chicken...) as the server synced them, by bot */
const VARIANTS = new WeakMap<Bot, Map<string, string[]>>();
/** Keep the server's variant registries (call once, before login): what a cat or wolf looks like is an index into them. */
export function watchVariants(bot: Bot): void {
  const m = new Map<string, string[]>();
  VARIANTS.set(bot, m);
  (bot as unknown as { _client: { on(e: string, f: (p: { id: string; entries: Array<{ key: string }> }) => void): void } })._client.on('registry_data', (p) => {
    if (/_variant$/.test(p.id)) m.set(p.id.replace('minecraft:', '').replace(/_variant$/, ''), p.entries.map((e) => e.key.replace('minecraft:', '')));
  });
}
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
  if (typeof v === 'number') { const names = VARIANTS.get(bot)?.get(e.name ?? ''); if (names?.[v]) out.push(names[v]!); }
  const collar = md('collar_color');
  if (typeof collar === 'number' && md('owneruuid')) out.push(`${COLOURS[collar]} collar`);
  return out.length ? out.join(', ') : undefined;
}
export interface SeenBlock { block: string; pos: [number, number, number]; dist: number; next_to?: string[] }

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Visible blocks matching `names` within `range`, nearest first; `perKind` caps each block name (a fence is two entries, not twenty). */
export function visibleBlocks(bot: Bot, names: RegExp | ((name: string) => boolean), range = 16, max = 10, perKind = Infinity): Block[] {
  const eye = eyeOf(bot);
  const match = typeof names === 'function' ? names : (n: string) => names.test(n);
  const found = blocksWithin(bot, match, range, max * 20).sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye));
  const out: Block[] = [], kinds = new Map<string, number>();
  for (const p of found) {
    const b = bot.blockAt(p);
    if (!b || (kinds.get(b.name) ?? 0) >= perKind || !lineOfSight(bot, eye, p)) continue;
    kinds.set(b.name, (kinds.get(b.name) ?? 0) + 1);
    out.push(b);
    if (out.length >= max) break;
  }
  return out;
}
const standsOut = (name: string) => !TERRAIN.test(name) && !NOTABLE.test(name);

/** Entities and notable blocks in sight. */
export function perceive(bot: Bot, o: { isDead?: (id: number) => boolean; range?: number; max?: number; blocks?: boolean; kinds?: ReadonlySet<string> } = {}): { entities: SeenEntity[]; blocks: SeenBlock[] } {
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
    const looks = e.type === 'player' || item ? undefined : looksOf(bot, e);
    entities.push({ id: e.id, type, pos: [r1(e.position.x), r1(e.position.y), r1(e.position.z)], dist: r1(d), ...(e.type === 'player' ? { name: e.username, facing: facingOf(e.yaw) } : item ? { name: item } : {}), ...(looks ? { looks } : {}) });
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
    return { block: b.name, pos: [b.position.x, b.position.y, b.position.z], dist: r1(b.position.offset(0.5, 0.5, 0.5).distanceTo(eye)), ...(next.length ? { next_to: next } : {}) };
  });
  return { entities: entities.slice(0, max), blocks };
}
