import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { Breath, airTicksLeft, findAirSources, MIN_RESERVE, sanitizePolicy } from './breath.ts';
import type { BlockLike, World } from './sim.ts';

/** Pool: water x,z in [0,20), y in [-10,0]; air above; stone roof at y=1 over x in [6,14]. */
function pool(opts: { pocketAt?: [number, number]; door?: [number, number, number] } = {}): World {
  const mk = (name: string, bb: string): BlockLike => ({ type: 0, name, boundingBox: bb, shapes: bb === 'block' ? [[0, 0, 0, 1, 1, 1]] : [], position: new Vec3(0, 0, 0) });
  const water = mk('water', 'empty'), air = mk('air', 'empty'), stone = mk('stone', 'block'), door = mk('oak_door', 'block');
  return {
    getBlock(p: Vec3) {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      if (opts.door && x === opts.door[0] && y === opts.door[1] && z === opts.door[2]) return door;
      if (x < 0 || x >= 20 || z < 0 || z >= 20) return y <= 1 ? stone : air;
      if (y < -10) return stone;
      const roofed = x >= 6 && x <= 14;
      if (y === 0 && roofed) {
        if (opts.pocketAt && x === opts.pocketAt[0] && z === opts.pocketAt[1]) return air; // notch in the roof
        return stone;
      }
      if (y === 1 && roofed) return stone; // roof is two thick: a notch is a sealed pocket
      if (y <= 0) return water;
      return air;
    },
  };
}

test('flood fill finds the open surface round a roof, with a route that goes round it', () => {
  const src = findAirSources(pool(), new Vec3(10.5, -6, 10.5));
  const best = src[0]!;
  assert.equal(best.kind, 'surface');
  assert.ok(best.stand.x < 6 || best.stand.x >= 15, `surface is outside the roof (x=${best.stand.x})`);
  assert.ok(best.distance >= 9, `swim distance includes going round (${best.distance})`);
  assert.ok(best.route.every((p) => !(p.x >= 6 && p.x < 15 && p.y >= 0)), 'route never passes through the roof');
});

test('an air pocket under the roof beats the farther surface', () => {
  const src = findAirSources(pool({ pocketAt: [10, 10] }), new Vec3(10.5, -6, 10.5));
  assert.equal(src[0]!.kind, 'pocket');
  assert.equal(src[0]!.distance, 5);
  assert.ok(src.some((s) => s.kind === 'surface'), 'surface still listed for a planner');
});

test('the inside of a door counts as breathable', () => {
  const src = findAirSources(pool({ door: [10, -5, 10] }), new Vec3(10.5, -9, 10.5));
  assert.equal(src[0]!.kind, 'door');
});

test('air budget: respiration stretches it, water breathing makes it unlimited', () => {
  const base = { pos: new Vec3(0, 0, 0), world: pool(), effects: [] as string[], respiration: 0 };
  assert.equal(airTicksLeft({ ...base, oxygen: 10 }).ticks, 150);
  assert.equal(airTicksLeft({ ...base, oxygen: 10, respiration: 3 }).ticks, 600);
  assert.equal(airTicksLeft({ ...base, oxygen: 2, effects: ['WaterBreathing'] }).ticks, Infinity);
});

test('policy requests are clamped: a mission cannot remove the safety reserve', () => {
  const p = sanitizePolicy({ reserveTicks: 0, refillTo: 3, allowed: [], searchRadius: 500 });
  assert.equal(p.reserveTicks, MIN_RESERVE);
  assert.equal(p.refillTo, 8);
  assert.ok(p.allowed.length > 0);
  assert.equal(p.searchRadius, 40);
});

test('reflex: deep under a roof it goes for the pocket in time, not the far surface', () => {
  const b = new Breath();
  const world = pool({ pocketAt: [10, 10] });
  const pos = new Vec3(10.5, -6, 10.5);
  let st = b.decide({ pos, oxygen: 20, effects: [], respiration: 0, world }, 0);
  assert.equal(st.mode, 'free');
  // air runs down; pocket is 5 blocks straight up (~23 ticks + 25% + 50 reserve = 79 ticks = oxygen ~5-6)
  let tick = 0, triggeredAt = -1;
  for (let o = 19; o >= 0 && triggeredAt < 0; o--) {
    tick += 15;
    st = b.decide({ pos, oxygen: o, effects: [], respiration: 0, world }, tick);
    if (st.mode === 'going_for_air') triggeredAt = o;
  }
  assert.equal(st.target!.kind, 'pocket');
  assert.ok(triggeredAt >= 5 && triggeredAt <= 7, `went for air at oxygen ${triggeredAt}`);
  // a mission asking for a bigger reserve goes earlier
  const careful = new Breath(); careful.setPolicy({ reserveTicks: 150 });
  careful.decide({ pos, oxygen: 20, effects: [], respiration: 0, world }, 0);
  const st2 = careful.decide({ pos, oxygen: 12, effects: [], respiration: 0, world }, 20);
  assert.equal(st2.mode, 'going_for_air');
});

test('search cost stays bounded in open deep water', () => {
  const mk = (name: string): BlockLike => ({ type: 0, name, boundingBox: 'empty', shapes: [], position: new Vec3(0, 0, 0) });
  const water = mk('water'), air = mk('air');
  const ocean: World = { getBlock: (p: Vec3) => (Math.floor(p.y) <= 0 ? water : air) };
  findAirSources(ocean, new Vec3(0.5, -25, 0.5)); // warm up
  // best of 3: a single wall-clock sample flakes when the machine is busy (a game client running)
  let ms = Infinity, src = findAirSources(ocean, new Vec3(0.5, -25, 0.5));
  for (let i = 0; i < 3; i++) { const t0 = performance.now(); src = findAirSources(ocean, new Vec3(0.5, -25, 0.5)); ms = Math.min(ms, performance.now() - t0); }
  assert.equal(src[0]?.kind, 'surface', 'finds the surface 25 up via the column probe');
  assert.equal(src[0]!.distance, 25);
  assert.ok(ms < 15, `search took ${ms.toFixed(1)} ms`);
  console.log(`  ocean search: ${ms.toFixed(2)} ms, ${src.length} sources`);
});

test('refilling at the top with somewhere dry to go: it lets go only once half the bar is back', () => {
  const b = new Breath();
  const world = pool();
  let st = b.decide({ pos: new Vec3(2.5, -3, 2.5), oxygen: 2, effects: [], respiration: 0, world, stayingUnder: false }, 0);
  assert.equal(st.mode, 'going_for_air');
  st = b.decide({ pos: new Vec3(2.5, -0.4, 2.5), oxygen: 3, effects: [], respiration: 0, world, stayingUnder: false }, 20);
  assert.equal(st.mode, 'refilling', 'eyes out of the water at 3 of 20: not yet');
  st = b.decide({ pos: new Vec3(2.5, -0.4, 2.5), oxygen: 7, effects: [], respiration: 0, world, stayingUnder: false }, 30);
  assert.equal(st.mode, 'refilling');
  st = b.decide({ pos: new Vec3(2.5, -0.4, 2.5), oxygen: 10, effects: [], respiration: 0, world, stayingUnder: false }, 40);
  assert.equal(st.mode, 'free');
});
