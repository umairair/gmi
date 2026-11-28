import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { alongOf, cellAt, latOf, LANE, mayDig, type Lane } from './comine.ts';

test('co-mining lane: cells round-trip through along/lateral in every heading, and our lane never touches their tunnel', () => {
  for (const dir of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>) {
    const l: Lane = { o: new Vec3(10, 64, -5), dir, side: 1 };
    for (const [k, lat] of [[0, 0], [5, 3], [-2, -3], [7, 1]]) {
      const c = cellAt(l, k!, lat!);
      assert.equal(alongOf(l, c.offset(0.5, 0, 0.5)) + 0, k);
      assert.equal(latOf(l, c.offset(0.5, 0, 0.5)) + 0, lat);
    }
    // a player standing in the middle of their cell is on the line
    assert.equal(latOf(l, new Vec3(10.5, 64, -4.5)) + 0, 0);
    const pa = 4;
    // ahead of them, their tunnel and its walls are never ours to break; our lane always is
    for (let k = -3; k <= 10; k++) {
      for (const lat of [-1, 0, 1]) assert.equal(mayDig(l, cellAt(l, k, lat), pa), false, `k ${k} lat ${lat}`);
      assert.equal(mayDig(l, cellAt(l, k, LANE), pa), true);
      assert.equal(mayDig(l, cellAt(l, k, -2), pa), true);
    }
    // digging across into our lane: only behind them
    assert.equal(mayDig(l, cellAt(l, pa - 2, 1), pa, true), true);
    assert.equal(mayDig(l, cellAt(l, pa, 1), pa, true), false);
    assert.equal(mayDig(l, cellAt(l, pa + 3, 0), pa, true), false);
  }
});
