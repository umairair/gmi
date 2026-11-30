/**
 * Deterministic movement test arenas, built with RCON `fill` commands in a far corner of the
 * disposable world (sky platforms, so natural terrain never interferes). Rebuilt whenever the
 * definition changes; each run can also restore an arena to its clean state.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export type Op = [number, number, number, number, number, number, string];
export interface Arena {
  name: string;
  origin: { x: number; y: number; z: number }; // world coordinates of local (0,0,0) = floor block
  size: { x: number; z: number };
  ops: Op[]; // in local coordinates; floor is y = 0, standing feet at y = 1
  start: [number, number, number];
  goal: [number, number, number];
  note: string;
}

const BASE = { x: 3000, y: 140, z: 3000 };
const SPACING = 80;

function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function frame(L: number, W: number): Op[] {
  return [
    [-2, -10, -2, L + 1, 16, W + 1, 'air'], // clear volume (split later if large)
    [0, 0, 0, L - 1, 0, W - 1, 'grass_block'],
    [-1, 1, -1, L, 14, -1, 'barrier'],
    [-1, 1, W, L, 14, W, 'barrier'],
    [-1, 1, -1, -1, 14, W, 'barrier'],
    [L, 1, -1, L, 14, W, 'barrier'],
  ];
}

function flat(): Omit<Arena, 'origin'> {
  return { name: 'flat', size: { x: 100, z: 13 }, ops: frame(100, 13), start: [3, 1, 6], goal: [94, 1, 6], note: '91-block open straight: sustained sprint-jumping, arrival' };
}

function field(): Omit<Arena, 'origin'> {
  return { name: 'field', size: { x: 64, z: 64 }, ops: frame(64, 64), start: [4, 1, 4], goal: [58, 1, 58], note: 'open 64x64: diagonal travel, turnarounds, following' };
}

function corridor(): Omit<Arena, 'origin'> {
  const N = 40;
  const ops = frame(N, N);
  ops.push([0, 1, 0, N - 1, 3, N - 1, 'stone_bricks']);
  // S-shaped 3-wide corridor with four 90-degree turns
  ops.push([2, 1, 2, 37, 3, 4, 'air']);
  ops.push([35, 1, 2, 37, 3, 20, 'air']);
  ops.push([2, 1, 18, 37, 3, 20, 'air']);
  ops.push([2, 1, 18, 4, 3, 37, 'air']);
  ops.push([2, 1, 35, 37, 3, 37, 'air']);
  return { name: 'corridor', size: { x: N, z: N }, ops, start: [3, 1, 3], goal: [36, 1, 36], note: '3-wide S corridor: smooth 90-degree turns, wall scraping' };
}

function forest(): Omit<Arena, 'origin'> {
  const L = 100, W = 31;
  const ops = frame(L, W);
  const r = rng(42);
  for (let x = 8, col = 0; x <= 92; x += 5, col++) {
    for (let z = col % 2 ? 5 : 2; z <= 28; z += 5) { // staggered rows: no clear lane
      if (r() < 0.25) continue;
      const tx = x + Math.floor(r() * 3) - 1, tz = z + Math.floor(r() * 3) - 1;
      if (Math.abs(tz - 15) <= 1 && (tx < 6 || tx > 94)) continue;
      const h = 4 + Math.floor(r() * 3);
      ops.push([tx - 2, h - 1, tz - 2, tx + 2, h, tz + 2, 'oak_leaves[persistent=true]']);
      ops.push([tx - 1, h + 1, tz - 1, tx + 1, h + 1, tz + 1, 'oak_leaves[persistent=true]']);
      ops.push([tx, 1, tz, tx, h, tz, 'oak_log']);
    }
  }
  for (let k = 0; k < 40; k++) {
    const x = 6 + Math.floor(r() * 88), z = 1 + Math.floor(r() * 29);
    ops.push([x, 1, z, x, 1, z, r() < 0.3 ? 'oak_leaves[persistent=true]' : 'short_grass']);
  }
  return { name: 'forest', size: { x: L, z: W }, ops, start: [2, 1, 15], goal: [97, 1, 15], note: 'oak forest with low canopy and bushes: weaving, head-bonk risk' };
}

function hills(): Omit<Arena, 'origin'> {
  const L = 100, W = 13;
  const ops = frame(L, W);
  const h = (x: number): number => {
    if (x < 10) return 0;
    if (x < 22) return Math.min(6, Math.floor((x - 10) / 2) + 1); // 1-up every 2 blocks
    if (x < 30) return 6;
    if (x < 42) return Math.max(1, 6 - Math.floor((x - 30) / 2)); // 1-down every 2
    if (x < 48) return 1;
    if (x < 51) return x - 46; // steep 1-per-block stairs: 2,3,4
    if (x < 58) return 5;
    if (x < 64) return 3; // 2-block drop
    return 0; // 3-block drop at 64
  };
  for (let x = 0; x < L; x++) {
    const y = h(x);
    if (y > 0) { ops.push([x, 1, 0, x, y, W - 1, 'dirt']); ops.push([x, y, 0, x, y, W - 1, 'grass_block']); }
  }
  // irregular bumpy ground 70..89
  const r = rng(7);
  for (let x = 70; x < 90; x += 2) for (let z = 0; z < W; z += 2) {
    const v = r();
    if (v < 0.45) continue;
    const y = v > 0.9 ? 2 : 1;
    ops.push([x, 1, z, x + 1, y, Math.min(W - 1, z + 1), y === 2 ? 'stone' : 'grass_block']);
  }
  return { name: 'hills', size: { x: L, z: W }, ops, start: [3, 1, 6], goal: [96, 1, 6], note: 'staircases, slopes, 2- and 3-block drops, bumpy ground' };
}

function obstacles(): Omit<Arena, 'origin'> {
  const L = 100, W = 15;
  const ops = frame(L, W);
  ops.push([14, 1, 2, 14, 3, 14, 'stone_bricks']); // wall, gap at z 0..1
  ops.push([28, 1, 0, 28, 3, 12, 'stone_bricks']); // wall, gap at z 13..14
  for (const x of [42, 47, 52]) ops.push([x, 1, 0, x, 1, W - 1, 'cobblestone']); // hurdles
  const r = rng(11);
  for (let x = 58; x <= 72; x += 3) for (let z = 1; z < W; z += 3) {
    const px = x + Math.floor(r() * 2), pz = z + Math.floor(r() * 2);
    ops.push([px, 1, pz, px, 2, pz, 'stone_bricks']);
  }
  ops.push([80, 3, 0, 90, 3, W - 1, 'stone_bricks']); // low ceiling: 2-block headroom
  return { name: 'obstacles', size: { x: L, z: W }, ops, start: [3, 1, 7], goal: [96, 1, 7], note: 'detour walls, 1-block hurdles, pillar field, low ceiling tunnel' };
}

function water(): Omit<Arena, 'origin'> {
  const L = 60, W = 13;
  const ops = frame(L, W);
  ops.push([18, -1, 0, 34, -1, W - 1, 'dirt']);
  ops.push([18, 0, 0, 34, 0, W - 1, 'water']);
  return { name: 'water', size: { x: L, z: W }, ops, start: [3, 1, 6], goal: [55, 1, 6], note: '17-wide pond (1 deep): swim, climb out without stalling' };
}

function gaps(): Omit<Arena, 'origin'> {
  const L = 70, W = 7;
  const ops = frame(L, W);
  ops.push([0, -1, 0, L - 1, -1, W - 1, 'stone']); // catch floor: a missed jump costs a 1-block dip
  for (const [a, b] of [[15, 15], [26, 27], [38, 40]] as const) ops.push([a, 0, 0, b, 0, W - 1, 'air']);
  return { name: 'gaps', size: { x: L, z: W }, ops, start: [3, 1, 3], goal: [66, 1, 3], note: '1-, 2- and 3-block gaps over a 1-deep catch trench (sprint-jump vs dip)' };
}

function hazards(): Omit<Arena, 'origin'> {
  const L = 80, W = 11;
  const ops = frame(L, W);
  ops.push([10, 0, 0, 22, 0, 3, 'lava']);
  ops.push([10, 0, 7, 22, 0, 10, 'lava']);
  ops.push([32, 0, 0, 34, 0, W - 1, 'lava']);
  ops.push([32, 0, 5, 34, 0, 5, 'stone_bricks']); // 1-wide bridge over lava
  ops.push([45, -8, 0, 60, 0, 4, 'air']); // cliff: 8-deep drop beside the path
  ops.push([45, -9, 0, 60, -9, 4, 'stone']);
  return { name: 'hazards', size: { x: L, z: W }, ops, start: [3, 1, 5], goal: [76, 1, 5], note: 'lava pools either side, 1-wide lava bridge, cliff edge' };
}

function blocked(): Omit<Arena, 'origin'> {
  const a = flat();
  return { ...a, name: 'blocked', note: 'flat lane; a wall is dropped across the route mid-run (gap at one side)' };
}

function pool(): Omit<Arena, 'origin'> {
  const L = 40, W = 24;
  const ops = frame(L, W);
  ops.push([6, -10, 2, 33, -10, 21, 'stone']); // pool floor
  ops.push([5, -9, 1, 34, 0, 1, 'stone']); ops.push([5, -9, 22, 34, 0, 22, 'stone']); // walls
  ops.push([5, -9, 1, 5, 0, 22, 'stone']); ops.push([34, -9, 1, 34, 0, 22, 'stone']);
  ops.push([6, -9, 2, 33, 0, 21, 'water']);
  ops.push([20, 0, 2, 26, 0, 21, 'stone']); // a slab of roof: no air straight up under it
  ops.push([23, 0, 6, 23, 0, 6, 'air']); ops.push([23, 1, 6, 23, 1, 6, 'stone']); // sealed air pocket in the roof
  ops.push([5, 0, 10, 5, 0, 14, 'water']); ops.push([34, 0, 10, 34, 0, 14, 'water']); // shallow way in and out
  return { name: 'pool', size: { x: L, z: W }, ops, start: [2, 1, 12], goal: [37, 1, 12], note: '28x20 pool, 10 deep, with a roofed strip: diving, sprint-swimming, surfacing for air' };
}

function cliff(): Omit<Arena, 'origin'> {
  const L = 32, W = 21;
  const ops = frame(L, W);
  ops.push([0, 1, 0, 9, 12, W - 1, 'stone']); // cliff: top surface y=13
  for (let i = 0; i < 12; i++) ops.push([10 + i, 1, 0, 10 + i, 12 - i, 1, 'stone']); // staircase down the side (z 0-1)
  ops.push([10, -6, 6, 19, -6, 14, 'stone']); ops.push([10, -5, 6, 19, 0, 14, 'water']); // deep pool (6) at the foot
  ops.push([10, -1, 16, 19, -1, 19, 'stone']); ops.push([10, 0, 16, 19, 0, 19, 'water']); // shallow pool (1) at the foot
  return { name: 'cliff', size: { x: L, z: W }, ops, start: [5, 13, 10], goal: [24, 1, 10], note: '12-high cliff with side stairs over a 6-deep pool (dive) and a 1-deep pool (must not dive)' };
}

/**
 * Underground and interior navigation (A1 P0): five lanes carved out of a solid stone mass, each
 * with its own start, goal and the waypoints a player would walk. Feet levels are local y.
 */
export interface Lane { start: [number, number, number]; goal: [number, number, number]; waypoints: Array<[number, number, number]> }
export const UNDERGROUND_LANES: Record<'tunnel' | 'stairs' | 'door' | 'ladder' | 'cave', Lane> = {
  tunnel: { start: [2, 1, 3], goal: [56, 1, 3], waypoints: [[20, 1, 3], [20, 1, 7], [40, 1, 7], [40, 1, 3], [56, 1, 3]] },
  stairs: { start: [2, 1, 12], goal: [32, 1, 12], waypoints: [[16, -5, 12], [32, 1, 12]] },
  door: { start: [2, 1, 18], goal: [30, 1, 18], waypoints: [[30, 1, 18]] },
  ladder: { start: [2, 1, 24], goal: [30, 1, 24], waypoints: [[8, 1, 24], [9, 7, 24], [19, 7, 24], [21, 1, 24], [30, 1, 24]] },
  cave: { start: [2, 1, 33], goal: [56, 1, 33], waypoints: [] }, // filled in by caveFloor()
};
/** Closed oak doors in the door lane; restored before every run (a run leaves them open). */
export const UNDERGROUND_DOORS: Op[] = [10, 20].flatMap((x): Op[] => [
  [x, 1, 18, x, 1, 18, 'oak_door[half=lower,facing=east,open=false,hinge=left]'],
  [x, 2, 18, x, 2, 18, 'oak_door[half=upper,facing=east,open=false,hinge=left]'],
]);

/** Cave feet levels per x (random walk: steps up of 1, drops of 1-3) and headroom per column. */
function caveFloor(): Array<{ x: number; h: number; head: number }> {
  const r = rng(77);
  const cols: Array<{ x: number; h: number; head: number }> = [];
  let h = 1;
  for (let x = 2; x <= 56; x++) {
    if (x > 4 && x < 54) {
      const u = r();
      if (u < 0.18 && h < 2) h += 1;
      else if (u < 0.3 && h > -3) h -= 1 + Math.floor(r() * Math.min(3, h + 3));
      else if (u < 0.4 && h < 1) h += 1;
    }
    if (x >= 54) h = Math.min(h + 1, 1); // climb back to the exit level
    cols.push({ x, h, head: r() < 0.3 ? 2 : 3 }); // some low ceilings: exactly 2 blocks of air
  }
  // a player needs 3 blocks of air to jump up a step (the head rises before moving over) and,
  // stepping down d blocks, headroom of d + 2 in the lower column while still at the upper height
  for (let i = 0; i < cols.length - 1; i++) {
    const a = cols[i]!, b = cols[i + 1]!;
    if (b.h > a.h) a.head = Math.max(a.head, 3);
    if (b.h < a.h) b.head = Math.max(b.head, a.h - b.h + 2);
  }
  return cols;
}

function underground(): Omit<Arena, 'origin'> {
  const L = 60, W = 40;
  const ops = frame(L, W);
  ops.push([0, -8, 0, L - 1, 9, W - 1, 'stone']); // solid mass; everything below is carved
  const air = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => ops.push([x1, y1, z1, x2, y2, z2, 'air']);
  // 1x2 tunnel with four 90-degree turns
  air(2, 1, 3, 20, 2, 3); air(20, 1, 3, 20, 2, 7); air(20, 1, 7, 40, 2, 7); air(40, 1, 3, 40, 2, 7); air(40, 1, 3, 56, 2, 3);
  // mined staircase: 6 down, a flat run, 6 up; 3 blocks of air per step so a player can walk/jump it
  air(2, 1, 12, 5, 2, 12);
  for (let k = 1; k <= 6; k++) air(5 + k, 1 - k, 12, 5 + k, 3 - k, 12);
  air(12, -5, 12, 20, -3, 12); // 3 high: jumping onto the first step up needs head room
  for (let k = 1; k <= 6; k++) air(20 + k, -5 + k, 12, 20 + k, -3 + k, 12);
  air(27, 1, 12, 32, 2, 12);
  // 1-wide corridor with two closed doors
  air(2, 1, 18, 30, 2, 18);
  ops.push(...UNDERGROUND_DOORS);
  // ladder up a 1x1 shaft to an upper tunnel, along it, then a ladder down another shaft
  air(2, 1, 24, 8, 2, 24);
  air(9, 1, 24, 9, 8, 24);
  for (let y = 1; y <= 6; y++) ops.push([9, y, 24, 9, y, 24, 'ladder[facing=west]']); // on the wall at x=10
  air(10, 7, 24, 19, 8, 24);
  air(20, 1, 24, 20, 8, 24);
  for (let y = 1; y <= 6; y++) ops.push([20, y, 24, 20, y, 24, 'ladder[facing=east]']); // on the wall at x=19
  air(21, 1, 24, 30, 2, 24);
  // natural-looking cave: uneven floor, 1-3 block drops, low ceilings, 3 wide with a ragged edge
  const cr = rng(78);
  for (const { x, h, head } of caveFloor()) {
    const z1 = 32 - (cr() < 0.3 ? 1 : 0), z2 = 34 + (cr() < 0.3 ? 1 : 0);
    air(x, h, z1, x, h + head - 1, z2);
  }
  return { name: 'underground', size: { x: L, z: W }, ops, start: [2, 1, 3], goal: [56, 1, 3], note: '1x2 tunnel with turns, mined stairs down and up, doors, ladders, uneven cave (lanes in UNDERGROUND_LANES)' };
}
{
  const cols = caveFloor();
  UNDERGROUND_LANES.cave.waypoints = cols.filter((c) => c.x % 6 === 2 || c.x === 56).map((c) => [c.x, c.h, 33]);
  UNDERGROUND_LANES.cave.goal = [56, cols.at(-1)!.h, 33];
}

/**
 * Gathering (slice S3): oak and birch trees on one side, a stone mound on the other with coal and
 * iron ore showing on its surface and more buried inside (unseen: a no-x-ray check). Rebuilt
 * before each gathering run, since the run consumes it.
 */
function grove(): Omit<Arena, 'origin'> {
  const L = 56, W = 32;
  const ops = frame(L, W);
  ops.push([0, -3, 0, L - 1, -1, W - 1, 'dirt']); // something under the grass to dig into
  const trees: Array<[number, number, number, string]> = [
    [10, 6, 5, 'oak'], [14, 11, 4, 'oak'], [9, 17, 6, 'birch'], [15, 22, 5, 'oak'], [10, 27, 4, 'birch'], [19, 15, 6, 'oak'], [20, 6, 5, 'birch'], [21, 26, 4, 'oak'],
  ];
  for (const [x, z, h, kind] of trees) {
    ops.push([x - 2, h - 1, z - 2, x + 2, h, z + 2, `${kind}_leaves[persistent=true]`]);
    ops.push([x - 1, h + 1, z - 1, x + 1, h + 1, z + 1, `${kind}_leaves[persistent=true]`]);
    ops.push([x, 1, z, x, h, z, `${kind}_log`]);
  }
  // stone mound: 12 x 16, 4 high, stepped edges
  ops.push([34, 1, 8, 47, 1, 25, 'stone'], [35, 2, 9, 46, 2, 24, 'stone'], [36, 3, 10, 45, 3, 23, 'stone'], [37, 4, 11, 44, 4, 22, 'stone']);
  ops.push([39, 4, 13, 40, 4, 14, 'coal_ore'], [42, 3, 23, 43, 3, 23, 'coal_ore'], [34, 1, 16, 34, 1, 17, 'iron_ore'], [44, 4, 20, 44, 4, 20, 'iron_ore']);
  ops.push([40, 2, 16, 41, 3, 18, 'iron_ore']); // buried: only mining in finds it
  return { name: 'grove', size: { x: L, z: W }, ops, start: [4, 1, 16], goal: [30, 1, 16], note: 'oak and birch trees, a stone mound with surface and buried coal/iron: gathering, crafting, mining' };
}

/**
 * Mining together (A7 "let's mine"): open ground on the west, then a solid block of stone 30 long and
 * 4 high to the barrier, its west face at x = 14. The tester tunnels east along z = 10; a lane three
 * blocks to either side (z = 13, z = 7) shows ore in its walls and ceiling, a coal vein runs from
 * the z = 13 lane's wall back to the tester's (22, 2, 11: beside the tester's tunnel, never to be
 * taken from it), and iron that a wooden pickaxe can't harvest. Rebuilt before each run.
 */
function quarry(): Omit<Arena, 'origin'> {
  const L = 44, W = 24;
  const ops = frame(L, W);
  ops.push([14, 0, 0, L - 1, 4, W - 1, 'stone']);
  for (const [x, y, z] of [[18, 2, 14], [19, 2, 14], [22, 2, 12], [22, 2, 11], [27, 3, 13], [31, 1, 14], [31, 1, 15], [20, 2, 6], [26, 1, 8], [30, 3, 7]]) ops.push([x!, y!, z!, x!, y!, z!, 'coal_ore']);
  ops.push([24, 1, 12, 24, 1, 12, 'iron_ore'], [28, 2, 6, 28, 2, 6, 'iron_ore']);
  return { name: 'quarry', size: { x: L, z: W }, ops, start: [10, 1, 13], goal: [36, 1, 13], note: 'open ground, then solid stone with ore beside two lanes: mining alongside a tunnelling player' };
}

/**
 * A team delivery (A7 "first team task": "get 64 logs and 32 cobblestone into this chest"): 20
 * trees with 5-log trunks (100 logs, every one reachable from the ground) in a 5 x 4 grid on the
 * west, a stepped stone mound on the east, the team chest between them. Rebuilt before each run.
 */
export const LUMBERYARD_CHEST: [number, number, number] = [35, 1, 20];
function lumberyard(): Omit<Arena, 'origin'> {
  const L = 56, W = 40;
  const ops = frame(L, W);
  ops.push([0, -3, 0, L - 1, -1, W - 1, 'dirt']);
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 4; j++) {
      const x = 6 + 6 * i, z = 9 + 7 * j, h = 5, kind = (i + j) % 2 ? 'birch' : 'oak';
      ops.push([x - 2, h - 1, z - 2, x + 2, h, z + 2, `${kind}_leaves[persistent=true]`]);
      ops.push([x - 1, h + 1, z - 1, x + 1, h + 1, z + 1, `${kind}_leaves[persistent=true]`]);
      ops.push([x, 1, z, x, h, z, `${kind}_log`]);
    }
  }
  ops.push([40, 1, 8, 52, 1, 32, 'stone'], [41, 2, 9, 51, 2, 31, 'stone'], [42, 3, 10, 50, 3, 30, 'stone']);
  ops.push([...LUMBERYARD_CHEST, ...LUMBERYARD_CHEST, 'chest[facing=west]']);
  return { name: 'lumberyard', size: { x: L, z: W }, ops, start: [34, 1, 17], goal: [34, 1, 23], note: 'trees west, stone east, a chest between: a two-agent delivery' };
}

/**
 * Travel that digs and places (A6): five lanes 7 wide along x, walled from each other with
 * barrier (no way round), each start at x = 4 and goal past an obstacle only digging or placing
 * gets through. `EARTHWORKS` names each lane's start, goal and obstacle. Rebuilt before each run.
 *  - pit (z 0-6): a dirt mound 4 high, a 3x3 pit in it 4 deep; start at the bottom, goal on top;
 *  - wall (z 8-14): stone 2 thick from the floor to the barrier top;
 *  - ledge (z 16-22): a stone plateau 3 high with sheer sides; the goal on top;
 *  - gap (z 24-30): the floor gone for 5 blocks, a catch floor 6 down;
 *  - planks (z 32-38): the wall lane again in oak planks: someone's build, the only way through.
 */
export const EARTHWORKS = {
  pit: { start: [4, 1, 3], goal: [10, 5, 3] },
  wall: { start: [4, 1, 11], goal: [18, 1, 11], wall: [10, 11] },
  ledge: { start: [5, 1, 19], goal: [14, 4, 19] },
  gap: { start: [5, 1, 27], goal: [19, 1, 27], gap: [10, 14] },
  planks: { start: [4, 1, 35], goal: [18, 1, 35], wall: [10, 11] },
} as const satisfies Record<string, { start: readonly [number, number, number]; goal: readonly [number, number, number]; [k: string]: unknown }>;
function earthworks(): Omit<Arena, 'origin'> {
  const L = 30, W = 39;
  const ops = frame(L, W);
  for (const z of [7, 15, 23, 31]) ops.push([0, 1, z, L - 1, 14, z, 'barrier']);
  ops.push([1, 1, 0, 12, 4, 6, 'dirt'], [3, 1, 2, 5, 4, 4, 'air']);
  ops.push([10, 1, 8, 11, 14, 14, 'stone']);
  ops.push([10, 1, 16, 20, 3, 22, 'stone']);
  ops.push([10, 0, 24, 14, 0, 30, 'air'], [10, -6, 24, 14, -6, 30, 'stone']);
  ops.push([10, 1, 32, 11, 14, 38, 'oak_planks']);
  return { name: 'earthworks', size: { x: L, z: W }, ops, start: [4, 1, 3], goal: [10, 5, 3], note: 'five walled lanes: a pit, a stone wall, a ledge, a gap and a plank wall, each passed only by digging or placing' };
}

/** arenas that play consumes (mining): rebuilt before each use */
/**
 * God mode (A12): flat open ground 128 long with one tree by the start and the only stone a low
 * outcrop 100+ blocks away, in plain view (the founder's 2026-11-30 case: stone in the distance it
 * couldn't see). Rebuilt before each run.
 */
function outcrop(): Omit<Arena, 'origin'> {
  const L = 128, W = 16;
  const ops = frame(L, W);
  ops.push([0, -3, 0, L - 1, -1, W - 1, 'dirt']);
  ops.push([6, 4, 6, 10, 5, 10, 'oak_leaves[persistent=true]'], [8, 1, 8, 8, 5, 8, 'oak_log']);
  ops.push([112, 1, 5, 118, 1, 11, 'stone'], [113, 2, 6, 117, 2, 10, 'stone'], [114, 3, 7, 116, 3, 9, 'stone']);
  return { name: 'outcrop', size: { x: L, z: W }, ops, start: [3, 1, 8], goal: [110, 1, 8], note: 'flat ground, the only stone an outcrop 110 blocks off in plain view: god-mode gathering' };
}

export const CONSUMED = new Set(['grove', 'quarry', 'lumberyard', 'earthworks', 'outcrop']);

// append only: an arena's place in this list fixes where it is built
const DEFS = [flat, field, corridor, forest, hills, obstacles, water, gaps, hazards, blocked, pool, cliff, underground, grove, quarry, lumberyard, earthworks, outcrop];

export const ARENAS: Record<string, Arena> = Object.fromEntries(
  DEFS.map((f, i) => {
    const a = f();
    return [a.name, { ...a, origin: { x: BASE.x, y: BASE.y, z: BASE.z + i * SPACING } }];
  }),
);

export function world(a: Arena, x: number, y: number, z: number): [number, number, number] {
  return [a.origin.x + x, a.origin.y + y, a.origin.z + z];
}

/** Split fills over the vanilla 32768-block limit along x. */
export function fillCommands(a: Arena, ops: Op[] = a.ops): string[] {
  const cmds: string[] = [];
  for (const [x1, y1, z1, x2, y2, z2, block] of ops) {
    const [ax, bx] = [Math.min(x1, x2), Math.max(x1, x2)];
    const vol = (Math.abs(y2 - y1) + 1) * (Math.abs(z2 - z1) + 1);
    const step = Math.max(1, Math.floor(32768 / vol));
    for (let x = ax; x <= bx; x += step) {
      const xe = Math.min(bx, x + step - 1);
      const [wx1, wy1, wz1] = world(a, x, y1, z1);
      const [wx2, wy2, wz2] = world(a, xe, y2, z2);
      cmds.push(`fill ${wx1} ${wy1} ${wz1} ${wx2} ${wy2} ${wz2} minecraft:${block}`);
    }
  }
  return cmds;
}

export function arenaHash(a: Arena): string {
  return createHash('sha1').update(JSON.stringify([a.origin, a.ops, 'biome:plains'])).digest('hex').slice(0, 12);
}

/** which arenas are built in which world: a second server (MC_SERVER_DIR, docs/DEVELOPMENT.md) keeps its own */
const STAMP = process.env.MC_SERVER_DIR ? `${process.env.MC_SERVER_DIR}/arenas.json` : '.local/arenas.json';
export function builtStamps(): Record<string, string> {
  return existsSync(STAMP) ? JSON.parse(readFileSync(STAMP, 'utf8')) : {};
}
export function saveStamp(name: string, hash: string) {
  const s = builtStamps();
  s[name] = hash;
  writeFileSync(STAMP, JSON.stringify(s, null, 2));
}

type Cmd = (c: string) => Promise<string>;

/** Build (or restore) an arena. `fill` needs loaded chunks, so the footprint is force-loaded meanwhile. */
export async function buildArena(cmd: Cmd, a: Arena) {
  const [x1, , z1] = world(a, -2, 0, -2);
  const [x2, , z2] = world(a, a.size.x + 1, 0, a.size.z + 1);
  await cmd(`forceload add ${x1} ${z1} ${x2} ${z2}`);
  for (const c of fillCommands(a)) {
    const r = await cmd(c);
    if (!/Successfully|No blocks were filled|filled/i.test(r)) throw new Error(`build ${a.name}: ${c} -> ${r}`);
  }
  // the arenas sit in whatever biome the seed put there; a cold one freezes open water into an
  // ice sheet within minutes (found in the pool), so pin a temperate biome
  // fillbiome counts whole 4x4x4 biome cells, so split in 8-block slabs along x
  for (let lx = -4; lx <= a.size.x + 4; lx += 8) {
    const [bx1, by1, bz1] = world(a, lx, -12, -4);
    const [bx2, by2, bz2] = world(a, Math.min(lx + 7, a.size.x + 4), 16, a.size.z + 4);
    const r = await cmd(`fillbiome ${bx1} ${by1} ${bz1} ${bx2} ${by2} ${bz2} minecraft:plains`);
    if (!/biome|Successfully|filled/i.test(r)) throw new Error(`fillbiome ${a.name}: ${r}`);
  }
  await cmd(`forceload remove ${x1} ${z1} ${x2} ${z2}`);
  saveStamp(a.name, arenaHash(a));
}

export async function ensureArenas(cmd: Cmd, names: string[]) {
  const stamps = builtStamps();
  for (const n of names) {
    const a = ARENAS[n];
    if (!a || stamps[n] === arenaHash(a)) continue;
    console.log(`building arena ${n}...`);
    await buildArena(cmd, a);
  }
}
