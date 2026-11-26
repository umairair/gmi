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
