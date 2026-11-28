import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coordinator } from './coordinator.ts';

const project = () => ({ id: 'p', chest: [0, 0, 0] as [number, number, number], wants: [{ item: 'log', count: 64 }, { item: 'cobblestone', count: 32 }] });

test('two agents spread over the items, then each keeps to its own', () => {
  const c = new Coordinator(project(), { unit: 16 });
  const a = c.claim('a', 0)!, b = c.claim('b', 0)!;
  assert.notEqual(a.item, b.item);
  assert.equal(a.count, 16);
  c.deliver('a', a.item, 16, 1);
  assert.equal(c.claim('a', 1)!.item, a.item); // its tool and place: keep at it
});

test('what is open is the want minus delivered minus claimed; complete is what was delivered', () => {
  const c = new Coordinator(project(), { unit: 16 });
  const a = c.claim('a', 0)!;
  assert.equal(c.open(a.item, 0), (a.item === 'log' ? 64 : 32) - 16);
  c.deliver('a', 'log', 70, 1); // a surplus, unclaimed: counted
  c.deliver('a', 'cobblestone', 31, 1);
  assert.equal(c.complete, false);
  assert.equal(c.claim('a', 2)!.count, 1); // the last block
  c.deliver('a', 'cobblestone', 1, 3);
  assert.equal(c.complete, true);
  assert.equal(c.claim('b', 4), null);
});

test('a claim not renewed lapses back to the pool; a heartbeat keeps it', () => {
  const c = new Coordinator({ ...project(), wants: [{ item: 'log', count: 16 }] }, { unit: 16, leaseMs: 1000 });
  c.claim('a', 0);
  assert.equal(c.claim('b', 500), null); // a holds it all
  assert.equal(c.heartbeat('a', 900), true);
  assert.equal(c.claim('b', 1500), null); // renewed at 900: good until 1900
  const b = c.claim('b', 2000)!; // a stopped (died, disconnected): its share is b's, whole (nobody else is working)
  assert.equal(b.count, 16);
  assert.equal(c.lapsed.length, 1);
  assert.equal(c.heartbeat('a', 2000), false); // a learns it no longer holds it
});

test('reservations: another agent leaves the same tree alone until it lapses', () => {
  const c = new Coordinator(project(), { reserveMs: 1000 });
  c.reserve('a', [10, 1, 10], 0);
  assert.equal(c.takenByOther('b', [10, 5, 10], 10), true); // higher up the same trunk
  assert.equal(c.takenByOther('b', [11, 1, 11], 10), true); // right beside it
  assert.equal(c.takenByOther('b', [12, 1, 10], 10), false);
  assert.equal(c.takenByOther('a', [10, 2, 10], 10), false); // its own
  assert.equal(c.takenByOther('b', [10, 1, 10], 1000), false); // lapsed
  c.reserve('a', [10, 1, 10], 0);
  c.release('a');
  assert.equal(c.takenByOther('b', [10, 1, 10], 10), false);
});

test('near the end the rest is split between whoever is working, down to a floor', () => {
  const c = new Coordinator({ ...project(), wants: [{ item: 'log', count: 40 }] }, { unit: 16 });
  assert.equal(c.claim('a', 0)!.count, 16); // alone so far: a whole unit
  assert.equal(c.claim('b', 0)!.count, 12); // 24 open, a working: half
  c.deliver('a', 'log', 16, 1);
  assert.equal(c.claim('a', 1)!.count, 6); // 12 open, b working: half
  c.deliver('b', 'log', 12, 2);
  assert.equal(c.claim('b', 2)!.count, 4); // 6 open, a working: half is 3, the floor is 4
  c.deliver('a', 'log', 6, 3);
  assert.equal(c.claim('a', 3)!.count, 2); // what is left
});
