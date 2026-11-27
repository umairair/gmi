import { test } from 'node:test';
import assert from 'node:assert/strict';
import { majorCollision } from './sim.ts';

const keys = (k: Partial<Record<'forward' | 'back' | 'left' | 'right' | 'sprint', boolean>>) =>
  ({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...k });

test('majorCollision: grazing a wall while running along it keeps the sprint', () => {
  // facing west (yaw +pi/2), moving west at sprint speed, aim 3 degrees into the wall
  const yaw = Math.PI / 2 + (3 * Math.PI) / 180;
  assert.equal(majorCollision(yaw, keys({ forward: true, sprint: true }), { x: -0.15, z: 0 }, true), false);
});

test('majorCollision: turning a corner into the far wall cancels it', () => {
  // was running west, now pressing north (yaw 0) at a tunnel corner
  assert.equal(majorCollision(0, keys({ forward: true, sprint: true }), { x: -0.15, z: 0 }, true), true);
});

test('majorCollision: strafe direction follows the yaw convention', () => {
  // facing north, holding left (west) while already moving west: minor
  assert.equal(majorCollision(0, keys({ left: true }), { x: -0.1, z: 0 }, true), false);
  assert.equal(majorCollision(0, keys({ right: true }), { x: -0.2, z: 0 }, true), true);
});
