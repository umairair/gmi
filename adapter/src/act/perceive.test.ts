import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { chestNote } from './perceive.ts';

const chest = (facing: string, type = 'single') => ({ name: 'chest', position: new Vec3(2, 1, 0), getProperties: () => ({ facing, type }) });

test('a single chest says where another chest joins it: beside its front, not behind it', () => {
  assert.match(chestNote(chest('west'))!, /at \[2, 1, 1\] or \[2, 1, -1\]/);
  assert.match(chestNote(chest('north'))!, /at \[3, 1, 0\] or \[1, 1, 0\]/);
  assert.equal(chestNote(chest('west', 'left')), 'double chest (left half), facing west');
  assert.equal(chestNote({ name: 'barrel', position: new Vec3(0, 0, 0), getProperties: () => ({ facing: 'up' }) }), undefined);
});
