import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlineNames, pickSpot, validName } from './playtest.ts';

test('playtest: names are checked before they reach an RCON command', () => {
  assert.ok(validName('umairforce') && validName('GMI_Alpha'));
  for (const bad of ['ab', 'a'.repeat(17), 'x y', 'a;stop', '@a', '', null]) assert.equal(validName(bad), false);
});

test('playtest: the meeting spot is 1500-4000 blocks from spawn', () => {
  for (const r of [0, 0.25, 0.5, 0.999]) { const { x, z } = pickSpot(() => r); const d = Math.hypot(x, z); assert.ok(d >= 1499 && d <= 4001, `${d}`); }
});

test('playtest: online names from the RCON list reply', () => {
  assert.deepEqual(onlineNames('There are 2 of a max of 8 players online: umairforce, GMI_Alpha'), ['umairforce', 'GMI_Alpha']);
  assert.deepEqual(onlineNames('There are 0 of a max of 8 players online: '), []);
  assert.deepEqual(onlineNames('There are 1 of a max of 8 players online: §eGMI_Alpha§r'), ['GMI_Alpha']);
});
