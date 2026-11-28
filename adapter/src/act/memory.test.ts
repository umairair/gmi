import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vec3 } from 'vec3';
import { placeName, WorldMemory } from './memory.ts';
import { pendingRequests } from '../agent.ts';
import { validateCall } from '../chat/tools.ts';
import type { TaskRecord } from '../tasks/arbiter.ts';

test('named places survive a restart, keep who named them, move on a rename and can be forgotten', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mem-')), 'seen.json');
  let t = 1000;
  const m = new WorldMemory('Alpha', file, () => {}, () => t);
  assert.equal(placeName('My Base!'), 'base');
  m.mark('my base', [10, 64, -5], 'overworld', 'Steve');
  m.mark('the mine', [40, 30, 2], 'overworld', 'Steve');
  m.mark('base', [-100, 70, 0], 'overworld', 'Alex'); // someone else's base is another place
  t += 120_000;
  const again = new WorldMemory('Alpha', file, () => {}, () => t);
  const places = again.placesFor(new Vec3(10, 64, -5), 'overworld');
  assert.deepEqual(places.map((p) => [p.name, p.whose, p.dist]), [['base', 'Steve', 0], ['mine', 'Steve', 46], ['base', 'Alex', 110]]);
  assert.equal(places[0]!.named, '2 min ago');
  assert.equal(again.places[0]!.by, 'Alpha', 'each record names the agent that keeps it');
  assert.deepEqual(again.placesFor(new Vec3(0, 0, 0), 'the_nether'), [], 'per dimension');
  again.mark('base', [11, 64, -5], 'overworld', 'Steve');
  assert.deepEqual(again.places.filter((p) => p.named_by === 'Steve' && p.name === 'base').map((p) => p.pos), [[11, 64, -5]], 'the same name from the same player moves it');
  assert.equal(again.unmark('the mine', 'Steve')?.name, 'mine');
  assert.equal(again.unmark('mine', 'Steve'), null);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { places: Array<{ name: string }> };
  assert.deepEqual(saved.places.map((p) => p.name).sort(), ['base', 'base']);
});

test('only a player\'s unfinished top-level requests are kept for after a restart', () => {
  const rec = (id: string, over: Partial<TaskRecord>): TaskRecord => ({ id, agentId: 'A', goal: { kind: 'have', item: 'log', count: 12 }, assignee: null, priority: 50, source: 'player', generation: 1, state: 'running', attempts: 0, createdTick: 0, requester: 'Steve', ...over });
  const kept = pendingRequests([
    rec('A:1', {}),
    rec('A:2', { parentId: 'A:1' }),
    rec('A:3', { source: 'self' }),
    rec('A:4', { source: 'reflex' }),
    rec('A:5', { state: 'done' }),
    rec('A:6', { goal: { kind: 'defeat', entityId: 7, mob: 'zombie' } }),
    rec('A:7', { state: 'suspended', goal: { kind: 'at', pos: [1, 2, 3], range: 1 } }),
  ]);
  assert.deepEqual(kept.map((t) => t.id), ['A:1', 'A:7']);
});

test('the mark tool is validated like any other', () => {
  const ctx = { self: 'Alpha', speaker: 'Steve', players: ['Steve'] };
  assert.deepEqual(validateCall({ name: 'mark', args: { name: 'base', at: null, forget: null } }, ctx), { ok: true, action: { tool: 'mark', args: { name: 'base', at: null, forget: false } } });
  assert.equal(validateCall({ name: 'mark', args: { name: 'farm', at: [1, 64, 2], forget: true } }, ctx).ok, true);
  assert.equal(validateCall({ name: 'mark', args: { name: '', at: null, forget: null } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'mark', args: { name: 'x', at: [1, 99999, 2], forget: null } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'mark', args: { name: 'x', at: null, forget: null, run: 'rm' } }, ctx).ok, false);
});
