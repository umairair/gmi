import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Goals, sameGoal } from './goals.ts';

const log = (dir: string) => readFileSync(join(dir, 'goals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; goal: string; reason: string; agent: string });

test('a goal is chosen with its reason, rewording keeps it, a different one drops it, done ends it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'goals-'));
  const g = new Goals('Alpha', dir);
  assert.equal(g.update('gather wood', 'no tools yet')?.type, 'chosen');
  assert.equal(g.update('gather wood for tools', null), null, 'reworded: same goal');
  assert.equal(g.current?.text, 'gather wood');
  assert.equal(g.update('get iron tools', 'stone breaks fast')?.type, 'chosen');
  assert.equal(g.recent.at(-1)?.result, 'dropped');
  assert.equal(g.update('get iron tools', 'made an iron pickaxe', true)?.type, 'done');
  assert.equal(g.current, null);
  assert.deepEqual(log(dir).map((e) => e.type), ['chosen', 'dropped', 'chosen', 'done']);
  assert.match(log(dir)[1]!.reason, /for "get iron tools": stone breaks fast/);
  assert.ok(log(dir).every((e) => e.agent === 'Alpha' && e.reason));
});

test('done with a new goal ends the old one and starts the next', () => {
  const g = new Goals('Alpha');
  g.update('build a shelter', 'night soon');
  const r = g.update('find iron', 'shelter is built, need better tools', true);
  assert.equal(r?.type, 'chosen');
  assert.equal(g.recent.at(-1)?.result, 'done');
  assert.equal(g.current?.text, 'find iron');
});

test('the goal survives a restart and is logged as resumed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'goals-'));
  new Goals('Alpha', dir).update('build a house by the lake', 'somewhere to keep things');
  const again = new Goals('Alpha', dir);
  assert.equal(again.current?.text, 'build a house by the lake');
  assert.equal(again.describe()?.why, 'somewhere to keep things');
  again.resumed();
  assert.equal(log(dir).at(-1)?.type, 'resumed');
});

test('sameGoal', () => {
  assert.ok(sameGoal('get wood', 'gather some wood'));
  assert.ok(!sameGoal('build a shelter', 'build a farm'));
  assert.ok(!sameGoal('mine iron', 'catch fish'));
});
