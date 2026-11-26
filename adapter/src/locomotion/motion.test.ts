import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEG, keysFor, springStep, wrap, yawTo, type Spring } from './motion.ts';

test('wrap keeps angles in [-pi, pi)', () => {
  assert.ok(Math.abs(wrap(3 * Math.PI) - -Math.PI) < 1e-9 || Math.abs(wrap(3 * Math.PI) - Math.PI) < 1e-9);
  assert.ok(Math.abs(wrap(-0.5) + 0.5) < 1e-12);
});

test('yawTo follows mineflayer convention', () => {
  assert.ok(Math.abs(yawTo(0, 0, 0, -1)) < 1e-9); // north is yaw 0
  assert.ok(Math.abs(yawTo(0, 0, -1, 0) - Math.PI / 2) < 1e-9); // west is +pi/2
});

test('keysFor maps relative heading to WASD sectors', () => {
  assert.deepEqual(keysFor(0, 0), { forward: true, back: false, left: false, right: false });
  assert.deepEqual(keysFor(-Math.PI / 2, 0), { forward: false, back: false, left: false, right: true });
  assert.deepEqual(keysFor(Math.PI / 4, 0), { forward: true, back: false, left: true, right: false });
  assert.deepEqual(keysFor(Math.PI, 0), { forward: false, back: true, left: false, right: false });
});

test('springStep turns smoothly: accelerates, then eases out without overshoot', () => {
  const s: Spring = { angle: 0, vel: 0 };
  const rates: number[] = [];
  for (let i = 0; i < 30; i++) { const a = s.angle; springStep(s, 90 * DEG, 0.45, 40 * DEG, 9 * DEG); rates.push(s.angle - a); }
  assert.ok(Math.abs(s.angle - 90 * DEG) < 1 * DEG, `settles near target, got ${s.angle / DEG}`);
  assert.ok(rates[0]! < rates[2]!, 'starts slower than it continues');
  assert.ok(Math.max(...rates) <= 40 * DEG + 1e-9, 'respects max rate');
  assert.ok(rates.every((r) => r >= -1e-9), 'never reverses (no overshoot)');
});
