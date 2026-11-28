import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Experience } from './experience.ts';

test('experience: each decision is a line outside the prompt, and the task it started joins it when it ends', () => {
  const dir = mkdtempSync(join(tmpdir(), 'exp-'));
  try {
    const x = new Experience('Alpha', dir);
    const id = x.decision({ source: 'mind', trigger: ['idle'], observation: { you: { pos: [0, 64, 0] } }, decision: { actions: [{ tool: 'get', args: { item: 'oak_log', count: 8 } }], reply: null, goal: 'wood' }, outcome: 'acted' }, 'Alpha:7');
    x.decision({ source: 'mind', trigger: ['timer'], observation: {}, decision: { actions: [], reply: null }, outcome: 'nothing' });
    x.taskEnded('Alpha:7', 'failed', 'no_source');
    x.taskEnded('Alpha:99', 'done', null); // not started by a logged decision: nothing to join
    const lines = readFileSync(join(dir, 'experience.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].type, 'decision');
    assert.deepEqual(lines[0].observation, { you: { pos: [0, 64, 0] } });
    assert.equal(lines[0].task, 'Alpha:7');
    assert.deepEqual([lines[2].type, lines[2].decision, lines[2].result, lines[2].reason], ['outcome', id, 'failed', 'no_source']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lessons: a failure is kept once and counted, shown for a later line about the same thing, and survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'exp-'));
  try {
    const x = new Experience('Alpha', dir);
    x.learnFailure('go sleep in that bed', 'run sleep in the bed', 'not_night at its sleep step');
    x.learnFailure('go sleep in that bed', 'run sleep in the bed', 'not_night at its sleep step');
    x.learnFailure('get me some iron', 'get 3 iron ingot', 'no_source');
    assert.equal(x.size, 2);
    const [l] = x.relevant('can you sleep in the bed now');
    assert.match(l!, /^asked "go sleep in that bed": run sleep in the bed failed: not_night at its sleep step \(2 times\), just now$/);
    assert.deepEqual(x.relevant('follow me'), []);
    assert.equal(new Experience('Alpha', dir).relevant('sleep in the bed').length, 1);
    x.clear();
    assert.equal(new Experience('Alpha', dir).size, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
