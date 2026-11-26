import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIntent } from './commands.ts';

test('parses movement requests', () => {
  assert.deepEqual(parseIntent('come here'), { kind: 'come' });
  assert.deepEqual(parseIntent('Can you follow me?'), { kind: 'follow' });
  assert.deepEqual(parseIntent('ok stop'), { kind: 'stop' });
  assert.deepEqual(parseIntent('hey'), { kind: 'greet' });
});

test('parses coordinates', () => {
  assert.deepEqual(parseIntent('go to 10 64 -20'), { kind: 'goto', x: 10, y: 64, z: -20 });
  assert.deepEqual(parseIntent('meet me at 100, -5'), { kind: 'goto', x: 100, y: null, z: -5 });
});

test('ignores unrelated chat', () => {
  assert.equal(parseIntent('nice house'), null);
});
