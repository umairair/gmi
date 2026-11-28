import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { buildReason, MADE } from './built.ts';
import { digOpen, type WorkLog } from '../tasks/gather.ts';

/** a tiny world: `blocks` by "x,y,z", air elsewhere */
function world(blocks: Record<string, string>) {
  return (p: Vec3) => ({ name: blocks[`${p.x},${p.y},${p.z}`] ?? 'air' });
}
const nobody = () => null;

test('made kinds are made; terrain is not', () => {
  for (const n of ['oak_planks', 'cobblestone', 'glass', 'glass_pane', 'oak_door', 'wall_torch', 'torch', 'crafting_table', 'stone_bricks', 'oak_stairs', 'cobblestone_wall', 'white_wool', 'stripped_oak_log', 'iron_block', 'rail']) assert.ok(MADE.test(n), n);
  for (const n of ['oak_log', 'stone', 'dirt', 'grass_block', 'oak_leaves', 'iron_ore', 'sand', 'deepslate', 'moss_block', 'snow_block', 'bone_block', 'magma_block']) assert.ok(!MADE.test(n), n);
});

test('a natural tree is fair game; every log of a log cabin is someone\'s build', () => {
  const tree = world({ '0,1,0': 'oak_log', '0,2,0': 'oak_log', '0,3,0': 'oak_log', '0,4,0': 'oak_leaves', '1,3,0': 'oak_leaves', '0,0,0': 'grass_block' });
  assert.equal(buildReason(tree, new Vec3(0, 1, 0), nobody, 'Alpha'), null);
  // a wall of logs 5 long and 3 high under a plank roof: the bottom middle log touches no planks itself
  const cabin: Record<string, string> = {};
  for (let x = 0; x < 5; x++) { for (let y = 1; y <= 3; y++) cabin[`${x},${y},0`] = 'oak_log'; cabin[`${x},4,0`] = 'oak_planks'; }
  const r = buildReason(world(cabin), new Vec3(2, 1, 0), nobody, 'Alpha');
  assert.match(r ?? '', /joined to a log beside oak_planks/);
  assert.match(buildReason(world(cabin), new Vec3(2, 3, 0), nobody, 'Alpha') ?? '', /^beside oak_planks/);
});

test('stone a torch is on is part of the build; stone beside its own tunnel plug is not', () => {
  const w = world({ '0,1,0': 'stone', '1,1,0': 'wall_torch', '5,1,0': 'stone', '6,1,0': 'cobblestone' });
  assert.match(buildReason(w, new Vec3(0, 1, 0), nobody, 'Alpha') ?? '', /wall_torch/);
  const plug = (p: Vec3) => (p.x === 6 ? 'Alpha' : null);
  assert.equal(buildReason(w, new Vec3(5, 1, 0), plug, 'Alpha'), null);
  // the plug itself is its own to take back
  assert.equal(buildReason(w, new Vec3(6, 1, 0), plug, 'Alpha'), null);
});

test('a natural block it saw a player place is theirs, and so is what touches it', () => {
  const w = world({ '0,1,0': 'oak_log', '0,2,0': 'oak_log', '3,1,0': 'dirt', '4,1,0': 'dirt' });
  const placed = (p: Vec3) => (p.x === 0 && p.y === 2 ? 'umairforce' : p.x === 4 ? 'umairforce' : null);
  assert.equal(buildReason(w, new Vec3(0, 2, 0), placed, 'Alpha'), 'umairforce placed it');
  assert.match(buildReason(w, new Vec3(0, 1, 0), placed, 'Alpha') ?? '', /beside a block umairforce placed/);
  assert.match(buildReason(w, new Vec3(3, 1, 0), placed, 'Alpha') ?? '', /umairforce/);
  assert.equal(buildReason(w, new Vec3(9, 1, 0), placed, 'Alpha'), null); // air
});

test('a tunnel cell that becomes part of a build while aiming is spared', async () => {
  const cell = new Vec3(0, 1, 0), neighbor = cell.offset(1, 0, 0);
  const stone = { name: 'stone', stateId: 1, boundingBox: 'block', digTime: () => 100 };
  let placed = false, digs = 0;
  const bot = {
    username: 'Alpha',
    entity: { onGround: true },
    inventory: { items: () => [] },
    blockAt: (p: Vec3) => p.equals(cell) ? stone : p.equals(neighbor) && placed ? { name: 'oak_planks' } : null,
    dig: async () => { digs++; },
    waitForTicks: async () => {},
  } as unknown as Bot;
  const work: WorkLog[] = [];

  const result = await digOpen(bot, cell, async () => { placed = true; }, (w) => work.push(w));

  assert.equal(result, 'blocked');
  assert.equal(digs, 0);
  assert.deepEqual(work, [{ kind: 'spared', block: 'stone', pos: [0, 1, 0], why: 'beside oak_planks at 1 1 0' }]);
});

test('moss carpets and geode basalt are terrain, other carpets are made', () => {
  for (const n of ['pale_moss_carpet', 'moss_carpet', 'smooth_basalt', 'oak_log', 'stone']) assert.equal(MADE.test(n), false, n);
  for (const n of ['red_carpet', 'oak_planks', 'cobblestone', 'smooth_stone', 'torch']) assert.equal(MADE.test(n), true, n);
});
