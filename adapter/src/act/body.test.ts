import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blocksWithin } from './body.ts';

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
