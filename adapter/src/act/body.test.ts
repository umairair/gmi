import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blocksWithin, floorDrop, stepOffSpot, type BlockLookup } from './body.ts';

/** a flat world of air sections (single-value) with a few blocks set, as prismarine-chunk lays them out */
function fakeBot(at: Vec3, blocks: Array<[number, number, number, number]>): Bot {
  const AIR = 0, names: Record<number, { name: string }> = { 0: { name: 'air' }, 1: { name: 'chest' }, 2: { name: 'stone' } };
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const set = new Map(blocks.map(([x, y, z, id]) => [key(x, y, z), id]));
  const sectionOf = (cx: number, cz: number, sy: number) => {
    const ids = [...set].filter(([k]) => { const [x, y, z] = k.split(',').map(Number) as [number, number, number]; return x >> 4 === cx && z >> 4 === cz && (y + 64) >> 4 === sy; }).map(([, id]) => id);
    return ids.length ? { palette: [AIR, ...new Set(ids)] } : { data: { value: AIR } };
  };
  return {
    entity: { position: at },
    game: { minY: -64, height: 384 },
    registry: { blocksByStateId: names },
    world: {
      getColumn: (cx: number, cz: number) => ({ sections: Array.from({ length: 24 }, (_, sy) => sectionOf(cx, cz, sy)) }),
      getBlockStateId: (p: Vec3) => set.get(key(p.x, p.y, p.z)) ?? AIR,
    },
  } as unknown as Bot;
}

test('blocksWithin finds blocks in diagonal chunk sections (mineflayer findBlocks misses them), nearest first, within range', () => {
  // agent in chunk (190, 194); the chest two chunks over in x and one in z, 18.9 blocks away
  const bot = fakeBot(new Vec3(3040.5, 141, 3116.5), [[3022, 141, 3120, 1], [3041, 141, 3117, 1], [3070, 141, 3116, 1], [3030, 141, 3116, 2]]);
  const got = blocksWithin(bot, (n) => n === 'chest', 24).map(String);
  assert.deepEqual(got, ['(3041, 141, 3117)', '(3022, 141, 3120)']);
  assert.equal(blocksWithin(bot, (n) => n === 'chest', 24, 1).length, 1);
});

test('launchPitch: thrown and shot things aim over a far target for the drop, and say when it is out of reach', async () => {
  const { launchPitch } = await import('./hands.ts');
  const deg = (r: number | null) => (r === null ? null : (r * 180) / Math.PI);
  const straight = (Math.atan2(4.7, 7.8) * 180) / Math.PI;
  assert.ok(deg(launchPitch(7.8, 4.7, { speed: 2.5, gravity: 0.05 }))! > straight, 'a trident up at a pillar top aims a little above it');
  const bow = deg(launchPitch(30, 0, { speed: 3, gravity: 0.05 }))!;
  assert.ok(bow > 2 && bow < 8, `a bow 30 blocks out aims a few degrees up (${bow})`);
  assert.equal(launchPitch(8, -1.3, { speed: 0.5, gravity: 0.05, up: 20 }), null, 'a splash potion does not carry 8 blocks');
  assert.notEqual(launchPitch(5, -1.3, { speed: 0.5, gravity: 0.05, up: 20 }), null);
});

/** a lookup over a set of solid cells (everything else air; `fluids` names some cells) */
function world(solid: Array<[number, number, number]>, fluids: Record<string, string> = {}): BlockLookup {
  const set = new Set(solid.map((p) => p.join(',')));
  return (p) => { const k = `${p.x},${p.y},${p.z}`; return fluids[k] ? { name: fluids[k]!, boundingBox: 'empty' } : set.has(k) ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }; };
}
// a staircase cut into a 4-thick slab (y 0-3) with a void under it: the bot stands on the bottom layer at z=4
const slab: Array<[number, number, number]> = [];
for (let x = -2; x <= 2; x++) for (let z = 0; z <= 8; z++) for (let y = 0; y <= 3; y++) slab.push([x, y, z]);
const cut = (cells: Array<[number, number, number]>) => slab.filter((c) => !cells.some((d) => d.join() === c.join()));
const stair = cut([[0, 1, 4], [0, 2, 4], [0, 3, 4], [0, 1, 3], [0, 2, 3], [0, 3, 3], [0, 3, 2], [0, 2, 2]]);

test('floorDrop: the last block under our feet over a void is a fall; with another block under the footprint, or a floor within 3, it is not', () => {
  const at = world(stair);
  assert.equal(floorDrop(at, new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), true), true, 'standing squarely on it over the void');
  assert.equal(floorDrop(at, new Vec3(0.5, 1, 4.1), new Vec3(0, 0, 4), true), false, 'our hitbox also rests on the step behind (0 0 3)');
  assert.equal(floorDrop(world(stair), new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 5), true), false, 'not the block under us');
  assert.equal(floorDrop(at, new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), false), false, 'not standing (mid-jump, swimming)');
  assert.equal(floorDrop(world([...stair, [0, -3, 4]]), new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), true), false, 'a floor 3 under it: a safe fall');
  assert.equal(floorDrop(world(stair, { '0,-1,4': 'lava' }), new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), true), true, 'lava under it');
  assert.equal(floorDrop(world(stair, { '0,-2,4': 'water' }), new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), true), false, 'water catches us');
  const edge = world(cut([[0, 1, 4], [0, 2, 4], [0, 1, 3], [0, 2, 3]])); // z=3's floor (y 0) still there
  assert.equal(floorDrop(edge, new Vec3(0.5, 1, 4.2), new Vec3(0, 0, 4), true), false, 'half on the block behind us: it holds us up');
});

test('stepOffSpot: back onto the previous step, in reach of the cell; null when boxed in', () => {
  const at = world(stair);
  // the step behind: feet at 0 1 3, on 0 0 3
  const s = stepOffSpot(at, new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), 4.5);
  assert.deepEqual(s && [s.x, s.y, s.z], [0, 1, 3]);
  assert.equal(stepOffSpot(world(cut([[0, 1, 4], [0, 2, 4]])), new Vec3(0.5, 1, 4.5), new Vec3(0, 0, 4), 4.5), null, 'a 1x1 shaft: nowhere to stand');
});
