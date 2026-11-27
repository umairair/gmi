/**
 * Sight (A11): a rendered first-person picture of what the agent sees, for a model's judgement
 * ("does that wall look right?"). A small ray caster over the blocks and entities the client
 * already has: each pixel's ray stops at the first opaque surface, and only glass, water and
 * other see-through blocks let it pass, so nothing hidden from a player standing here can show
 * (no x-ray, by construction). Flat colours per block (no game textures are shipped), face
 * shading like the game's, block edges and a little per-block grain so voxels read as blocks,
 * entities as boxes, distance fog. Renders in slices that yield to the event loop, so the tick
 * loop never waits on it (~0.1-0.5 s for a 480x270 view).
 */
import { createRequire } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { eyeOf } from './body.ts';
import { pitchTo, yawTo } from '../locomotion/motion.ts';
import { facingOf } from './perceive.ts';

const require = createRequire(import.meta.url);

export type RGB = [number, number, number];
/** an axis-aligned box inside a block (0..1), or in world coordinates for an entity */
export type Box = readonly [number, number, number, number, number, number];
export interface BlockLook {
  name: string;
  boxes: readonly Box[];
  rgb: RGB;
  /** the top face's colour when it differs (grass, logs) */
  top?: RGB;
  /** ore flecks */
  speck?: RGB;
  /** 1 opaque; below 1 the ray goes on through (glass, water) */
  alpha: number;
  /** lit by itself (lava, torches, glowstone): not darkened at night */
  glow?: boolean;
}
export interface SeenThing { name: string; box: Box; rgb: RGB; head?: RGB }
export interface Scene {
  /** block state id at integer coordinates (0: air or not loaded) */
  stateAt(x: number, y: number, z: number): number;
  /** how a state looks, or null for air */
  look(stateId: number): BlockLook | null;
  entities: readonly SeenThing[];
  /** daylight 0.35 (night) .. 1 (day) */
  light: number;
}
export interface Camera { eye: readonly [number, number, number]; yaw: number; pitch: number; fovDeg?: number }
export interface ViewOptions { width?: number; height?: number; range?: number; signal?: AbortSignal }
export interface CenterHit { block?: string; entity?: string; pos: [number, number, number]; dist: number }
export interface View { png: Buffer; width: number; height: number; ms: number; center: CenterHit | null; yaw: number; pitch: number; /** the raw RGB pixels (for tests and checks; the model gets the PNG) */ rgb: Uint8Array }

// ---------------------------------------------------------------------------------------------
// colours

const DYES: Record<string, RGB> = {
  white: [233, 236, 236], orange: [240, 118, 19], magenta: [189, 68, 179], light_blue: [58, 175, 217], yellow: [248, 197, 39],
  lime: [112, 185, 25], pink: [237, 141, 172], gray: [62, 68, 71], light_gray: [142, 142, 134], cyan: [21, 137, 145],
  purple: [121, 42, 172], blue: [53, 57, 157], brown: [114, 71, 40], green: [84, 109, 27], red: [160, 39, 34], black: [20, 21, 25],
};
const PLANKS: Record<string, RGB> = {
  oak: [162, 130, 78], spruce: [114, 84, 48], birch: [192, 175, 121], jungle: [160, 115, 80], acacia: [168, 90, 50],
  dark_oak: [66, 43, 20], mangrove: [117, 54, 48], cherry: [226, 178, 172], bamboo: [193, 173, 80], crimson: [101, 48, 70],
  warped: [43, 104, 99], pale_oak: [227, 217, 213],
};
const BARK: Record<string, RGB> = {
  oak: [109, 85, 50], spruce: [58, 37, 16], birch: [216, 215, 210], jungle: [85, 67, 25], acacia: [103, 96, 86],
  dark_oak: [60, 46, 26], mangrove: [84, 66, 41], cherry: [54, 33, 44], crimson: [92, 25, 29], warped: [58, 58, 77], pale_oak: [88, 80, 78],
};
const ORE: Record<string, RGB> = {
  coal: [30, 30, 30], iron: [216, 175, 147], copper: [190, 110, 80], gold: [252, 238, 75], diamond: [92, 219, 213],
  emerald: [23, 221, 98], lapis: [31, 67, 180], redstone: [230, 20, 20], nether_quartz: [235, 230, 220], nether_gold: [252, 238, 75],
};
/** first match wins: [pattern, colour, extra] */
const SOLID: Array<[RegExp, RGB, Partial<BlockLook>?]> = [
  [/^grass_block$/, [134, 96, 67], { top: [106, 170, 64] }],
  [/^(podzol)$/, [134, 96, 67], { top: [90, 63, 28] }],
  [/^mycelium$/, [134, 96, 67], { top: [111, 99, 105] }],
  [/^(dirt|coarse_dirt|rooted_dirt|farmland|dirt_path)$/, [134, 96, 67]],
  [/^(mud|packed_mud)$/, [80, 70, 60]],
  [/^(bedrock)$/, [70, 70, 70]],
  [/cobbled_deepslate|deepslate/, [78, 78, 82]],
  [/mossy_cobble|mossy_stone/, [105, 120, 90]],
  [/cobblestone/, [112, 112, 112]],
  [/^(stone_bricks|stone_brick_\w+|chiseled_stone_bricks|cracked_stone_bricks)$/, [122, 121, 122]],
  [/^smooth_stone/, [158, 158, 158]],
  [/andesite/, [136, 136, 137]], [/granite/, [149, 103, 85]], [/diorite/, [188, 188, 188]], [/tuff/, [108, 109, 102]], [/calcite/, [223, 224, 220]],
  [/^stone|^stone_/, [125, 125, 125]],
  [/^gravel$/, [131, 127, 126]], [/^red_sand$/, [190, 102, 33]], [/red_sandstone/, [186, 99, 29]], [/sandstone/, [216, 203, 155]], [/^(sand|suspicious_sand)$/, [219, 207, 163]],
  [/^clay$/, [160, 166, 179]], [/^snow/, [249, 254, 254]], [/^(packed_ice|blue_ice)$/, [141, 180, 250]],
  [/^iron_(block|door|trapdoor|bars)$|^heavy_weighted|^anvil|_anvil$|^hopper$|^cauldron$|^chain$/, [205, 205, 205]],
  [/^gold_block$|^light_weighted/, [246, 208, 61]], [/^diamond_block$/, [98, 237, 228]], [/^emerald_block$/, [42, 203, 87]], [/^lapis_block$/, [30, 67, 140]],
  [/^redstone_block$/, [175, 24, 5]], [/^coal_block$/, [16, 15, 15]], [/copper/, [192, 107, 79]], [/^netherite_block$|^ancient_debris$/, [66, 61, 63]],
  [/quartz/, [235, 229, 222]], [/amethyst/, [133, 97, 191]], [/^obsidian$|crying_obsidian/, [20, 15, 30]],
  [/^(bricks|brick_\w+)$/, [150, 75, 60]], [/nether_brick/, [44, 22, 26]], [/^netherrack$/, [110, 50, 50]], [/^(soul_sand|soul_soil)$/, [81, 62, 50]],
  [/end_stone/, [219, 222, 158]], [/purpur/, [169, 125, 169]], [/prismarine/, [99, 156, 151]], [/blackstone/, [42, 36, 41]], [/basalt/, [80, 80, 85]],
  [/^crafting_table$/, [120, 80, 45], { top: [160, 120, 80] }], [/^(furnace|blast_furnace|smoker|dispenser|dropper|observer)$/, [110, 110, 110]],
  [/chest$|^barrel$/, [160, 110, 40]], [/^bookshelf$|chiseled_bookshelf/, [110, 80, 50], { top: [162, 130, 78] }], [/^lectern$|^composter$|^loom$|cartography|fletching|smithing/, [140, 105, 65]],
  [/^tnt$/, [200, 50, 40], { top: [190, 180, 170] }], [/^hay_block$/, [200, 170, 30]], [/^melon$/, [110, 145, 30]], [/pumpkin|jack_o_lantern/, [227, 140, 27]],
  [/^cactus$/, [80, 130, 40]], [/^moss/, [89, 109, 45]], [/^bone_block$/, [229, 225, 207]], [/sponge/, [195, 192, 74]], [/^slime_block$/, [110, 190, 90]],
  [/^(enchanting_table)$/, [50, 30, 40], { top: [160, 40, 40] }], [/^bell$|^lantern$|^soul_lantern$/, [220, 180, 60]], [/^jukebox$|^note_block$/, [110, 70, 50]],
];
const GLOW = /^(lava|torch|wall_torch|soul_torch|soul_wall_torch|glowstone|sea_lantern|shroomlight|lantern|soul_lantern|jack_o_lantern|redstone_lamp|campfire|soul_campfire|fire|soul_fire|magma_block|end_rod|ochre_froglight|verdant_froglight|pearlescent_froglight|beacon)$/;
const FLOWERS: Record<string, RGB> = {
  poppy: [200, 30, 30], rose_bush: [200, 30, 30], red_tulip: [200, 30, 30], dandelion: [240, 220, 40], sunflower: [240, 200, 30],
  blue_orchid: [40, 150, 220], cornflower: [70, 100, 220], allium: [180, 110, 220], lilac: [200, 150, 210], azure_bluet: [220, 225, 230],
  oxeye_daisy: [230, 230, 220], white_tulip: [230, 230, 220], lily_of_the_valley: [235, 235, 230], orange_tulip: [230, 120, 30], pink_tulip: [235, 160, 190], peony: [230, 170, 200],
};

const hashStr = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** How a block looks (pure: from its name and collision boxes). null for air. */
export function blockLook(name: string, boxes: readonly Box[]): BlockLook | null {
  if (/^(air|cave_air|void_air|barrier|light|structure_void)$/.test(name)) return null;
  const glow = GLOW.test(name);
  if (/^(water|bubble_column)$/.test(name)) return { name, boxes: [[0, 0, 0, 1, 0.875, 1]], rgb: [50, 100, 220], alpha: 0.28 };
  if (name === 'lava') return { name, boxes: [[0, 0, 0, 1, 0.875, 1]], rgb: [215, 95, 15], alpha: 1, glow: true };
  let shape = boxes.length ? boxes : null;
  const dye = /^(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_/.exec(name)?.[1];
  const wood = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak)_/.exec(name)?.[1];
  let rgb: RGB | undefined, extra: Partial<BlockLook> = {}, alpha = 1;
  if (/glass|^ice$/.test(name)) {
    rgb = dye ? DYES[dye] : name === 'ice' ? [145, 183, 253] : [205, 225, 235];
    alpha = dye ? 0.5 : 0.22;
  } else if (/_ore$/.test(name)) {
    const mineral = name.replace(/^deepslate_/, '').replace(/_ore$/, '');
    rgb = name.startsWith('deepslate_') ? [78, 78, 82] : /^nether/.test(mineral) ? [110, 50, 50] : [125, 125, 125];
    extra = { speck: ORE[mineral] ?? [200, 200, 200] };
  } else if (dye && /(wool|carpet|concrete|terracotta|bed|banner|candle|shulker_box)$/.test(name)) {
    const c = DYES[dye]!;
    rgb = /terracotta/.test(name) ? [Math.round(c[0] * 0.7 + 40), Math.round(c[1] * 0.6 + 30), Math.round(c[2] * 0.6 + 25)] : c;
  } else if (/leaves$/.test(name)) {
    rgb = name.startsWith('cherry') ? [230, 170, 200] : name.startsWith('spruce') ? [45, 80, 45] : name.startsWith('birch') ? [95, 130, 55] : name.startsWith('pale_oak') ? [150, 160, 140] : [55, 110, 35];
  } else if (wood && /_(log|wood|stem|hyphae)$/.test(name)) {
    rgb = name.startsWith('stripped_') ? PLANKS[wood] : BARK[wood] ?? PLANKS[wood];
    extra = { top: PLANKS[wood] };
  } else if (/^stripped_/.test(name)) {
    const w = /^stripped_(\w+?)_(log|wood|stem|hyphae)$/.exec(name)?.[1];
    rgb = (w && PLANKS[w]) || [160, 130, 80];
  } else if (FLOWERS[name]) {
    rgb = FLOWERS[name];
  } else if (/grass$|fern$|sapling$|^vine$|^seagrass|kelp|^sugar_cane$|^bush$|bush$|^wheat$|^carrots$|^potatoes$|^beetroots$|lily_pad|^azalea$|roots$/.test(name)) {
    rgb = /^wheat$/.test(name) ? [160, 170, 60] : [85, 145, 50];
  } else if (wood) {
    rgb = PLANKS[wood];
    if (/door|trapdoor/.test(name)) rgb = rgb!.map((v) => Math.round(v * 0.8)) as RGB;
  } else if (/torch|lantern|campfire|fire$/.test(name)) {
    rgb = name.startsWith('soul') ? [100, 220, 230] : [255, 200, 80];
  } else if (/^rail$|_rail$/.test(name)) {
    rgb = [150, 130, 100];
  } else if (/redstone_wire|redstone_torch|^lever$|_button$|_pressure_plate$/.test(name)) {
    rgb = /redstone/.test(name) ? [200, 20, 20] : [125, 125, 125];
  } else {
    for (const [re, c, x] of SOLID) if (re.test(name)) { rgb = c; extra = x ?? {}; break; }
  }
  if (!rgb) { const h = hashStr(name); rgb = [90 + (h & 0x5f), 90 + ((h >> 8) & 0x5f), 90 + ((h >> 16) & 0x5f)]; }
  if (!shape) {
    // no collision box: plants, torches, rails, signs; give them a small body so they show
    shape = /rail|redstone_wire|pressure_plate|lily_pad|tripwire|carpet|snow$/.test(name) ? [[0, 0, 0, 1, 0.07, 1]]
      : /torch/.test(name) ? [[0.43, 0, 0.43, 0.57, 0.62, 0.57]]
      : /^(short_grass|fern|dead_bush|seagrass|wheat|carrots|potatoes|beetroots)$|sapling|_tulip|^(poppy|dandelion|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|blue_orchid)$/.test(name) ? [[0.25, 0, 0.25, 0.75, 0.6, 0.75]]
      : /^(tall_grass|large_fern|sugar_cane|kelp|kelp_plant|tall_seagrass|sunflower|lilac|rose_bush|peony)$/.test(name) ? [[0.2, 0, 0.2, 0.8, 1, 0.8]]
      : /sign|banner|ladder|vine|lichen|button|lever|fire$|^cobweb$|^light$/.test(name) ? [[0.2, 0.2, 0.2, 0.8, 0.8, 0.8]]
      : [[0.25, 0, 0.25, 0.75, 0.75, 0.75]];
    if (!/torch|fire|rail|sign|banner|redstone_wire|lever|button|carpet|pressure_plate/.test(name)) alpha = Math.min(alpha, 0.6);
  }
  return { name, boxes: shape, rgb, alpha, ...(glow ? { glow } : {}), ...extra };
}

const ENTITY_RGB: Array<[RegExp, RGB, RGB?]> = [
  [/^player$/, [60, 90, 170], [205, 160, 120]], [/^(zombie|husk|drowned|zombie_villager)$/, [50, 110, 120], [95, 150, 85]], [/^skeleton|^stray|^bogged/, [200, 200, 200]],
  [/^creeper$/, [70, 180, 60]], [/^spider|cave_spider/, [55, 45, 40], [180, 20, 20]], [/^enderman$/, [20, 20, 25], [190, 60, 230]], [/^witch$/, [80, 50, 100]],
  [/^cow$|^mooshroom$/, [80, 55, 40], [220, 220, 220]], [/^pig$/, [240, 160, 160]], [/^sheep$/, [230, 230, 230], [190, 170, 150]], [/^chicken$/, [240, 240, 240], [220, 40, 40]],
  [/^(horse|donkey|mule|camel|llama)$/, [140, 100, 60]], [/^(wolf)$/, [210, 210, 210]], [/^(cat|ocelot)$/, [200, 150, 80]], [/villager|wandering_trader/, [110, 80, 60], [190, 140, 110]],
  [/^iron_golem$/, [205, 200, 190]], [/^(item)$/, [240, 220, 90]], [/arrow|trident/, [120, 90, 60]], [/boat|raft/, [160, 120, 70]], [/minecart/, [130, 130, 135]],
  [/^(experience_orb)$/, [170, 240, 60]], [/^(slime|magma_cube)$/, [100, 200, 90]],
];
export function entityColours(name: string): { rgb: RGB; head?: RGB } {
  for (const [re, rgb, head] of ENTITY_RGB) if (re.test(name)) return { rgb, ...(head ? { head } : {}) };
  const h = hashStr(name);
  return { rgb: [120 + (h & 0x7f), 60 + ((h >> 8) & 0x7f), 120 + ((h >> 16) & 0x5f)] };
}

// ---------------------------------------------------------------------------------------------
// the ray caster

/** ray vs box: entry distance and the axis of the entry face (0 x, 1 y, 2 z; sign from the ray), or null */
function hitBox(ox: number, oy: number, oz: number, ix: number, iy: number, iz: number, b: Box, tMin: number, tMax: number): { t: number; axis: number } | null {
  let t0 = tMin, t1 = tMax, axis = -1;
  const o = [ox, oy, oz], inv = [ix, iy, iz];
  for (let a = 0; a < 3; a++) {
    let ta = (b[a]! - o[a]!) * inv[a]!, tb = (b[a + 3]! - o[a]!) * inv[a]!;
    if (Number.isNaN(ta) || Number.isNaN(tb)) { if (o[a]! < b[a]! || o[a]! > b[a + 3]!) return null; continue; }
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) { t0 = ta; axis = a; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  return { t: t0, axis };
}

interface Hit { t: number; rgb: RGB; axis: number; neg: boolean; glow: boolean; block?: string; entity?: string; voxel?: [number, number, number] }

const SHADE = [0.62, 1, 0.8]; // x faces, y (top; bottom is 0.5), z faces: roughly the game's
const mix = (a: number, b: number, f: number) => a + (b - a) * f;

/** Render one view of `scene` from `cam`. Async: yields to the event loop between slices of rows. */
export async function renderView(scene: Scene, cam: Camera, o: ViewOptions = {}): Promise<View> {
  const t0 = performance.now();
  const W = o.width ?? 480, H = o.height ?? 270, range = o.range ?? 64;
  const fov = ((cam.fovDeg ?? 70) * Math.PI) / 180;
  const [ex, ey, ez] = cam.eye;
  // mineflayer yaw: 0 faces north (-z), counter-clockwise; pitch up is positive
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fwd = [-sy * cp, sp, -cy * cp], right = [cy, 0, -sy];
  const up = [right[1]! * fwd[2]! - right[2]! * fwd[1]!, right[2]! * fwd[0]! - right[0]! * fwd[2]!, right[0]! * fwd[1]! - right[1]! * fwd[0]!];
  const tanY = Math.tan(fov / 2), tanX = tanY * (W / H);
  const light = Math.max(0.35, Math.min(1, scene.light));
  const zenith: RGB = [mix(10, 110, light), mix(14, 150, light), mix(35, 240, light)].map(Math.round) as RGB;
  const horizon: RGB = [mix(25, 175, light), mix(30, 205, light), mix(55, 255, light)].map(Math.round) as RGB;
  const looks = new Map<number, BlockLook | null>();
  const lookOf = (id: number) => { let l = looks.get(id); if (l === undefined) { l = scene.look(id); looks.set(id, l); } return l; };
  const ents = scene.entities.filter((e) => Math.hypot((e.box[0] + e.box[3]) / 2 - ex, (e.box[2] + e.box[5]) / 2 - ez) < range);

  const out = new Uint8Array(W * H * 3);
  let center: CenterHit | null = null;

  const shadeHit = (h: Hit, dx: number, dy: number, dz: number): RGB => {
    const hx = ex + dx * h.t, hy = ey + dy * h.t, hz = ez + dz * h.t;
    let f = h.axis === 1 ? (h.neg ? 1 : 0.5) : SHADE[h.axis]!;
    let rgb = h.rgb;
    if (h.voxel) {
      const [vx, vy, vz] = h.voxel;
      // fractional position on the face, and its distance to the nearest edge of the block
      const u = h.axis === 0 ? hz - vz : hx - vx, v = h.axis === 1 ? hz - vz : hy - vy;
      const edge = Math.min(u, 1 - u, v, 1 - v), w = Math.max(0.035, h.t * 0.0035);
      const grain = hashStr(`${vx},${vy},${vz}`);
      f *= 0.94 + ((grain & 0xff) / 255) * 0.12;
      const look = h.block ? lookOf(scene.stateAt(vx, vy, vz)) : null;
      if (look?.speck) {
        const cell = hashStr(`${vx},${vy},${vz},${h.axis},${Math.floor(u * 4)},${Math.floor(v * 4)}`);
        if ((cell & 3) === 0) rgb = look.speck;
      }
      if (edge < w) f *= 0.72;
    }
    if (!h.glow) f *= light;
    const fog = Math.max(0, Math.min(1, (h.t - range * 0.55) / (range * 0.45)));
    const sky = horizon;
    return [mix(rgb[0] * f, sky[0], fog), mix(rgb[1] * f, sky[1], fog), mix(rgb[2] * f, sky[2], fog)];
  };

  const trace = (dx: number, dy: number, dz: number): { rgb: RGB; first: Hit | null } => {
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    // nearest entity first: blocks in front of it hide it
    let ent: Hit | null = null;
    for (const e of ents) {
      const h = hitBox(ex, ey, ez, ix, iy, iz, e.box, 0.05, ent?.t ?? range);
      if (h && h.axis >= 0) {
        const hy = ey + dy * h.t;
        const head = e.head && hy > e.box[4] - (e.box[4] - e.box[1]) * 0.25;
        ent = { t: h.t, rgb: head ? e.head! : e.rgb, axis: h.axis, neg: [dx, dy, dz][h.axis]! < 0, glow: false, entity: e.name };
      }
    }
    const tEnd = ent?.t ?? range;
    let x = Math.floor(ex), y = Math.floor(ey), z = Math.floor(ez);
    const stX = dx > 0 ? 1 : -1, stY = dy > 0 ? 1 : -1, stZ = dz > 0 ? 1 : -1;
    const dX = Math.abs(ix), dY = Math.abs(iy), dZ = Math.abs(iz);
    let tX = dx !== 0 ? (dx > 0 ? x + 1 - ex : ex - x) * dX : Infinity;
    let tY = dy !== 0 ? (dy > 0 ? y + 1 - ey : ey - y) * dY : Infinity;
    let tZ = dz !== 0 ? (dz > 0 ? z + 1 - ez : ez - z) * dZ : Infinity;
    let t = 0, transmit = 1, first: Hit | null = null;
    const acc: RGB = [0, 0, 0];
    while (t < tEnd && transmit > 0.03) {
      const id = scene.stateAt(x, y, z);
      if (id) {
        const look = lookOf(id);
        if (look) {
          let best: { t: number; axis: number } | null = null;
          for (const b of look.boxes) {
            const h = hitBox(ex - x, ey - y, ez - z, ix, iy, iz, b, Math.max(t - 1e-6, 0), tEnd);
            if (h && (!best || h.t < best.t)) best = h;
          }
          if (best) {
            const axis = best.axis < 0 ? 1 : best.axis;
            const neg = [dx, dy, dz][axis]! < 0;
            const top = axis === 1 && neg && look.top;
            const hit: Hit = { t: best.t, rgb: top ? look.top! : look.rgb, axis, neg, glow: !!look.glow, block: look.name, voxel: [x, y, z] };
            first ??= hit;
            const c = shadeHit(hit, dx, dy, dz);
            const a = look.alpha;
            for (let i = 0; i < 3; i++) acc[i] = acc[i]! + c[i]! * a * transmit;
            transmit *= 1 - a;
          }
        }
      }
      if (tX < tY && tX < tZ) { x += stX; t = tX; tX += dX; }
      else if (tY < tZ) { y += stY; t = tY; tY += dY; }
      else { z += stZ; t = tZ; tZ += dZ; }
    }
    let back: RGB;
    if (transmit > 0.03 && ent) { back = shadeHit(ent, dx, dy, dz); first ??= ent; }
    else if (transmit > 0.03) {
      const k = Math.max(0, Math.min(1, dy * 1.6));
      back = dy >= 0 ? [mix(horizon[0], zenith[0], k), mix(horizon[1], zenith[1], k), mix(horizon[2], zenith[2], k)] : [horizon[0] * 0.75, horizon[1] * 0.75, horizon[2] * 0.78];
    } else back = [0, 0, 0];
    return { rgb: [acc[0] + back[0] * transmit, acc[1] + back[1] * transmit, acc[2] + back[2] * transmit], first };
  };

  let slice = performance.now();
  for (let py = 0; py < H; py++) {
    if (o.signal?.aborted) throw new Error('aborted');
    const sv = (1 - (2 * (py + 0.5)) / H) * tanY;
    for (let px = 0; px < W; px++) {
      const su = ((2 * (px + 0.5)) / W - 1) * tanX;
      let dx = fwd[0]! + right[0]! * su + up[0]! * sv, dy = fwd[1]! + right[1]! * su + up[1]! * sv, dz = fwd[2]! + right[2]! * su + up[2]! * sv;
      const n = Math.hypot(dx, dy, dz); dx /= n; dy /= n; dz /= n;
      const { rgb } = trace(dx, dy, dz);
      const i = (py * W + px) * 3;
      out[i] = Math.max(0, Math.min(255, Math.round(rgb[0]))); out[i + 1] = Math.max(0, Math.min(255, Math.round(rgb[1]))); out[i + 2] = Math.max(0, Math.min(255, Math.round(rgb[2])));
    }
    if (performance.now() - slice > 6) { await new Promise((r) => setImmediate(r)); slice = performance.now(); }
  }
  // what the crosshair is on, and the crosshair itself (inverted pixels, like the game's)
  const c = trace(fwd[0]!, fwd[1]!, fwd[2]!).first;
  if (c) {
    const pos: [number, number, number] = c.voxel ?? [ex + fwd[0]! * c.t, ey + fwd[1]! * c.t, ez + fwd[2]! * c.t].map((v) => Math.floor(v)) as [number, number, number];
    center = { ...(c.block ? { block: c.block } : {}), ...(c.entity ? { entity: c.entity } : {}), pos, dist: Math.round(c.t * 10) / 10 };
  }
  const cx = W >> 1, cyy = H >> 1;
  for (let d = -5; d <= 5; d++) for (const [px, py] of [[cx + d, cyy], [cx, cyy + d]] as const) {
    const i = (py * W + px) * 3;
    for (let k = 0; k < 3; k++) out[i + k] = 255 - out[i + k]!;
  }
  return { png: encodePng(W, H, out), width: W, height: H, ms: Math.round(performance.now() - t0), center, yaw: cam.yaw, pitch: cam.pitch, rgb: out };
}

/** A minimal PNG (8-bit RGB, one IDAT). */
export function encodePng(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------------------------------------
// the bot's own view

/** The scene as this bot's client has it: loaded blocks and tracked entities (rendering decides what shows). */
export function botScene(bot: Bot): Scene {
  const w = bot.world as unknown as { getBlockStateId(p: Vec3): number | undefined };
  const Block = require('prismarine-block')(bot.registry) as { fromStateId(id: number, biome: number): { name: string; shapes?: number[][] } };
  const p = new Vec3(0, 0, 0);
  const entities: SeenThing[] = [];
  for (const e of Object.values(bot.entities)) {
    if (!e || e === bot.entity || !e.position) continue;
    const name = e.name ?? e.type ?? 'entity';
    const half = (e.width || (name === 'item' ? 0.25 : 0.6)) / 2, h = e.height || (name === 'item' ? 0.25 : 1.8);
    const { x, y, z } = e.position;
    entities.push({ name: e.username ?? name, box: [x - half, y, z - half, x + half, y + h, z + half], ...entityColours(name) });
  }
  const t = bot.time?.timeOfDay ?? 6000;
  // full light 0..12000, dark 13800..22200, ramps between (dusk and dawn)
  const light = t < 12000 ? 1 : t < 13800 ? 1 - ((t - 12000) / 1800) * 0.65 : t < 22200 ? 0.35 : 0.35 + ((t - 22200) / 1800) * 0.65;
  return {
    stateAt(x, y, z) { p.x = x; p.y = y; p.z = z; return w.getBlockStateId(p) ?? 0; },
    look(id) {
      const b = Block.fromStateId(id, 0);
      return blockLook(b.name, (b.shapes ?? []).map((s) => s as unknown as Box));
    },
    entities,
    light: Math.min(1, light),
  };
}

/** Where the camera is: its own eyes, facing where it faces, or turned to look at `at` (a player can turn and look). */
export function botCamera(bot: Bot, at?: readonly [number, number, number] | null): Camera {
  const e = eyeOf(bot);
  if (!at) return { eye: [e.x, e.y, e.z], yaw: bot.entity.yaw, pitch: bot.entity.pitch };
  const [x, y, z] = [at[0] + 0.5, at[1] + 0.5, at[2] + 0.5];
  return { eye: [e.x, e.y, e.z], yaw: yawTo(e.x, e.z, x, z), pitch: pitchTo(x - e.x, y - e.y, z - e.z) };
}

/** A line for the model about a view: which way it faces and what the crosshair is on. */
export function describeView(v: Pick<View, 'yaw' | 'pitch' | 'center'>): string {
  const pitch = (v.pitch * 180) / Math.PI;
  const tilt = pitch > 20 ? ', looking up' : pitch < -20 ? ', looking down' : '';
  const c = v.center;
  const on = c ? `the + is on ${c.block ?? c.entity} at [${c.pos.join(' ')}], ${c.dist} blocks away` : 'the + is on open sky';
  return `Facing ${facingOf(v.yaw)}${tilt}; ${on}.`;
}

/** What the agent sees now (or turned towards `at`), as a PNG. */
export function lookNow(bot: Bot, at?: readonly [number, number, number] | null, o: ViewOptions = {}): Promise<View> {
  return renderView(botScene(bot), botCamera(bot, at), o);
}
