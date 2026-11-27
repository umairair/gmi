import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { blockLook, renderView, type Box, type Scene, type SeenThing } from './sight.ts';

const FULL: Box[] = [[0, 0, 0, 1, 1, 1]];
const NAMES = ['air', 'stone', 'diamond_block', 'glass', 'grass_block'];

/** a flat grass floor at y = -1, plus whatever blocks are placed */
function scene(blocks: Record<string, string>, entities: SeenThing[] = []): Scene {
  return {
    stateAt(x, y, z) {
      const b = blocks[`${x},${y},${z}`];
      if (b) return NAMES.indexOf(b);
      return y === -1 && Math.abs(x) < 40 && Math.abs(z) < 40 ? NAMES.indexOf('grass_block') : 0;
    },
    look: (id) => blockLook(NAMES[id]!, NAMES[id] === 'glass' ? FULL : FULL),
    entities,
    light: 1,
  };
}
const wall = (z: number, name = 'stone') => {
  const out: Record<string, string> = {};
  for (let x = -12; x <= 12; x++) for (let y = -1; y <= 8; y++) out[`${x},${y},${z}`] = name;
  return out;
};
const diamondish = (rgb: Uint8Array) => {
  let n = 0;
  for (let i = 0; i < rgb.length; i += 3) if (rgb[i]! < 160 && rgb[i + 1]! > 150 && rgb[i + 2]! > 140 && rgb[i + 1]! - rgb[i]! > 50) n++;
  return n;
};
// eye 1.62 above the floor, facing north (-z)
const cam = { eye: [0.5, 1.62, 0.5] as const, yaw: 0, pitch: 0 };
const opts = { width: 96, height: 54 };

test('no x-ray: a diamond block behind a stone wall never shows, and shows once the wall is gone', async () => {
  const hidden = { ...wall(-4), '0,1,-7': 'diamond_block' };
  const blocked = await renderView(scene(hidden), cam, opts);
  assert.equal(diamondish(blocked.rgb), 0);
  assert.deepEqual(blocked.center, { block: 'stone', pos: [0, 1, -4], dist: 3.5 });
  const open = await renderView(scene({ '0,1,-7': 'diamond_block' }), cam, opts);
  assert.ok(diamondish(open.rgb) > 20, `diamond pixels ${diamondish(open.rgb)}`);
  assert.equal(open.center?.block, 'diamond_block');
});

test('glass is seen through, as a player sees through it', async () => {
  const v = await renderView(scene({ ...wall(-4, 'glass'), '0,1,-7': 'diamond_block' }), cam, opts);
  assert.ok(diamondish(v.rgb) > 10);
  assert.equal(v.center?.block, 'glass');
});

test('entities show in front of a wall and are hidden behind one', async () => {
  const zombie: SeenThing = { name: 'zombie', box: [0.2, 0, -2.3, 0.8, 1.95, -1.7], rgb: [255, 0, 255] };
  const front = await renderView(scene(wall(-4), [zombie]), cam, opts);
  assert.equal(front.center?.entity, 'zombie');
  const behind = { ...zombie, box: [0.2, 0, -7.3, 0.8, 1.95, -6.7] as Box };
  const hidden = await renderView(scene(wall(-4), [behind]), cam, opts);
  assert.equal(hidden.center?.block, 'stone');
  let magenta = 0;
  for (let i = 0; i < hidden.rgb.length; i += 3) if (hidden.rgb[i]! > 150 && hidden.rgb[i + 1]! < 60 && hidden.rgb[i + 2]! > 150) magenta++;
  assert.equal(magenta, 0);
});

test('the picture is a valid PNG of the requested size', async () => {
  const v = await renderView(scene(wall(-4)), cam, opts);
  assert.deepEqual([...v.png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(v.png.readUInt32BE(16), 96);
  assert.equal(v.png.readUInt32BE(20), 54);
  const idat = v.png.indexOf('IDAT');
  const len = v.png.readUInt32BE(idat - 4);
  assert.equal(inflateSync(v.png.subarray(idat + 4, idat + 4 + len)).length, (96 * 3 + 1) * 54);
});

test('block colours: grass tops, dyes, ores and plants', () => {
  assert.deepEqual(blockLook('grass_block', FULL)?.top, [106, 170, 64]);
  assert.deepEqual(blockLook('red_wool', FULL)?.rgb, [160, 39, 34]);
  assert.ok(blockLook('iron_ore', FULL)?.speck);
  assert.equal(blockLook('air', []), null);
  const poppy = blockLook('poppy', [])!;
  assert.ok(poppy.boxes.length === 1 && poppy.alpha < 1);
  assert.ok(blockLook('glass', FULL)!.alpha < 0.5);
});
