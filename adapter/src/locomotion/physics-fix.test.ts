import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import './physics-fix.ts';

const require = createRequire(import.meta.url);
const AABB = require('prismarine-physics/lib/aabb.js');

test('a player resting on a face cannot slip into the block through float error', () => {
  const block = new AABB(73, 91, 1, 74, 92, 2); // sand block, north face of our position at z=2
  const z = 2.3; // where the server parks us: edge 2.3 - 0.3 = 1.9999999999999998
  const player = new AABB(73.4 - 0.3, 91, z - 0.3, 73.4 + 0.3, 92.8, z + 0.3);
  assert.ok(player.minZ < 2, 'precondition: float error puts the edge inside the face');
  assert.equal(block.computeOffsetZ(player, -0.1), 0 - (player.minZ - 2), 'movement into the face is clamped');
});

test('blockKey is unique across neighbours and signs', async () => {
  const { blockKey } = await import('./sim.ts');
  const seen = new Set<number>();
  for (const x of [-2097151, -1, 0, 1, 2097151]) for (const y of [-64, 0, 1, 447]) for (const z of [-2097151, -1, 0, 1, 2097151]) {
    const k = blockKey(x, y, z);
    assert.ok(Number.isSafeInteger(k));
    assert.ok(!seen.has(k)); seen.add(k);
  }
});

test('minecraft-data memoisation returns the same data object', async () => {
  const { createRequire: cr } = await import('node:module');
  const r = cr(import.meta.url);
  const mc = r('minecraft-data');
  assert.equal(mc('1.21.11'), mc('1.21.11'));
  assert.ok(mc('1.21.11').blocksByName.stone);
});

test('swimming: sprint-swims level at ~3.9 b/s, dives looking down, surfaces looking up', async () => {
  const { patchSwimming } = await import('./physics-fix.ts');
  const r = createRequire(import.meta.url);
  const mcData = r('minecraft-data')('1.21.11');
  const Block = r('prismarine-block')('1.21.11');
  const { Physics } = r('prismarine-physics');
  const { Vec3 } = r('vec3');
  const water = Block.fromStateId(mcData.blocksByName.water.defaultState, 0);
  const air = Block.fromStateId(mcData.blocksByName.air.defaultState, 0);
  // ocean from y=0 to y=40, air above, no floor reached in these runs
  const world = { getBlock: (p: { x: number; y: number; z: number }) => { const b = Math.floor(p.y) < 40 ? water : air; const c = Object.create(b); c.position = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return c; } };
  const physics = Physics(mcData, world);
  patchSwimming(physics);
  const body = (pitch: number, sprint: boolean, jump = false) => ({
    pos: new Vec3(0.5, 20, 0.5), vel: new Vec3(0, 0, 0), yaw: 0, pitch, onGround: false, isInWater: true, isInLava: false, isInWeb: false,
    isCollidedHorizontally: false, isCollidedVertically: false, jumpTicks: 0, jumpQueued: false, sneakCollision: false,
    attributes: {}, effects: {}, jumpBoost: 0, speed: 0, slowness: 0, dolphinsGrace: 0, slowFalling: 0, levitation: 0, depthStrider: 0, elytraFlying: false, elytraEquipped: false, fireworkRocketDuration: 0,
    control: { forward: true, back: false, left: false, right: false, jump, sprint, sneak: false },
  });
  const run = (b: ReturnType<typeof body>, n: number) => { for (let i = 0; i < n; i++) physics.simulatePlayer(b, world); return b; };
  const level = run(body(0, true), 60);
  const z0 = level.pos.z; run(level, 20);
  const hs = Math.abs(level.pos.z - z0); // blocks per second (20 ticks)
  assert.ok(hs > 3.6 && hs < 4.2, `sprint-swim speed ${hs.toFixed(2)} b/s`);
  assert.ok(Math.abs(level.pos.y - 20) < 0.3, `level swim holds depth (y=${level.pos.y.toFixed(2)})`);
  const slow = run(body(0, false), 60);
  const s0 = slow.pos.z; run(slow, 20);
  assert.ok(Math.abs(slow.pos.z - s0) < hs * 0.6, 'swimming without sprint is much slower');
  const dive = run(body(-60 * Math.PI / 180, true), 40);
  assert.ok(dive.pos.y < 17, `dives when looking down (y=${dive.pos.y.toFixed(2)})`);
  const sinkPlain = run(body(0, false), 20).pos.y;
  const sneaker = body(0, false); sneaker.control.sneak = true;
  assert.ok(run(sneaker, 20).pos.y < sinkPlain - 2, 'sneaking in water sinks fast');
  const up = run(body(80 * Math.PI / 180, true, true), 40);
  assert.ok(up.pos.y > 24, `rises when looking up with jump (y=${up.pos.y.toFixed(2)})`);
});

test('dive rule: fall speed after h blocks matches vanilla gravity and sets the water depth needed', async () => {
  const { fallSpeedAfter } = await import('./planner.ts');
  assert.ok(Math.abs(fallSpeedAfter(1) - 0.37) < 0.05); // 5 ticks of gravity to fall 1 block
  assert.ok(fallSpeedAfter(12) > 1.1 && fallSpeedAfter(12) < 1.3); // ~1.2 b/tick: needs 3 blocks of water
  assert.ok(fallSpeedAfter(200) < 3.93); // terminal velocity ~3.92 b/tick
});

test('a sharp turn in a 1-wide tunnel goes round the corner instead of walking a loop', async () => {
  const { applyDrive } = await import('./sim.ts');
  const r = createRequire(import.meta.url);
  const mcData = r('minecraft-data')('1.21.11');
  const Block = r('prismarine-block')('1.21.11');
  const { Physics } = r('prismarine-physics');
  const { Vec3 } = r('vec3');
  const stone = Block.fromStateId(mcData.blocksByName.stone.defaultState, 0);
  const air = Block.fromStateId(mcData.blocksByName.air.defaultState, 0);
  // 1x2 tunnel: east along z=0 for x 0..5, then the corner cell (5, 0) turns north (-z) to z=-6
  const open = (x: number, y: number, z: number) => (y === 1 || y === 2) && ((z === 0 && x >= 0 && x <= 5) || (x === 5 && z <= 0 && z >= -6));
  const world = { getBlock: (p: { x: number; y: number; z: number }) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); const c = Object.create(open(x, y, z) ? air : stone); c.position = new Vec3(x, y, z); return c; } };
  const physics = Physics(mcData, world);
  // the overshoot seen in follow_tunnel: in the corner cell, pressed against its far wall and still
  // facing the way we came in (+z here would be the wall; we face east), aim north down the tunnel
  for (const startYaw of [-Math.PI / 2, Math.PI]) {
    const body = {
      pos: new Vec3(5.7, 1, 0.5), vel: new Vec3(0, 0, 0), yaw: startYaw, pitch: 0, onGround: true, isInWater: false, isInLava: false, isInWeb: false,
      isCollidedHorizontally: false, isCollidedVertically: false, jumpTicks: 0, jumpQueued: false, sneakCollision: false,
      attributes: {}, effects: {}, jumpBoost: 0, speed: 0, slowness: 0, dolphinsGrace: 0, slowFalling: 0, levitation: 0, depthStrider: 0, elytraFlying: false, elytraEquipped: false, fireworkRocketDuration: 0,
      control: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    };
    const cam = { angle: startYaw, vel: 0 };
    let t = 0;
    for (; t < 60 && body.pos.z > -3; t++) { applyDrive(body as never, cam, { aimX: 5.5, aimZ: -5.5, sprint: false, jump: 'auto', lookYaw: null }, world as never, 20); physics.simulatePlayer(body, world); }
    assert.ok(t < 25, `turned from yaw ${(startYaw * 180 / Math.PI).toFixed(0)} and walked 3.5 blocks in ${t} ticks`);
  }
});
