import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Arbiter, PRIORITY, type Channel, type Skill, type SkillCtl, type TaskEvent, type TaskRecord } from './arbiter.ts';
import { isComplete, splitGoal, type WorldView } from './goals.ts';
import { EatReflex } from './reflexes.ts';
import { planAfterRespawn } from './runtime.ts';
import { respawnLine } from '../agent.ts';

/** A fake world + skills that record which task holds which control, tick by tick. */
function rig() {
  const world: WorldView & { food: number } = { agentId: 'a1', pos: [0, 0, 0], food: 20, health: 20, inventory: { bread: 3 }, playerPos: () => [5, 0, 0], entityPos: () => null };
  const controls: Record<Channel, string | null> = { move: null, look: null, hands: null };
  const log: string[] = [];
  const ctls = new Map<string, SkillCtl>();
  const writes: Array<{ ch: Channel; id: string }> = [];
  const factory = (t: Readonly<TaskRecord>): Skill | null => {
    if (t.goal.kind === 'have') return null;
    const channels: Channel[] = t.goal.kind === 'fed' ? ['move', 'hands'] : ['move', 'look'];
    return {
      channels,
      start(ctl) {
        for (const c of channels) { assert.equal(controls[c], null, `${t.id} took ${c} while ${controls[c]} held it`); controls[c] = t.id; writes.push({ ch: c, id: t.id }); }
        ctls.set(t.id, ctl); log.push(`start ${t.goal.kind}`);
      },
      suspend() { for (const c of channels) if (controls[c] === t.id) controls[c] = null; log.push(`suspend ${t.goal.kind}`); },
      cancel() { for (const c of channels) if (controls[c] === t.id) controls[c] = null; log.push(`cancel ${t.goal.kind}`); },
    };
  };
  const arb = new Arbiter('a1', () => world, factory);
  const events: TaskEvent[] = [];
  arb.on('task', (e: TaskEvent) => events.push(e));
  return { world, controls, log, ctls, arb, events, writes };
}

test('a reflex interrupts a follow and the follow resumes when the reflex goal is met', () => {
  const { world, controls, log, ctls, arb, events } = rig();
  const follow = arb.submit({ kind: 'follow', player: 'P', distance: 3 }, { slot: 'directive' })!;
  arb.tick();
  assert.equal(controls.move, follow.id);
  world.food = 10;
  const eat = arb.submit({ kind: 'fed', atLeast: 18 }, { priority: PRIORITY.reflex, source: 'reflex', slot: 'reflex:eat' })!;
  arb.tick();
  assert.equal(controls.move, eat.id, 'eating took the move channel');
  assert.deepEqual(log, ['start follow', 'suspend follow', 'start fed'], 'loser released before winner started');
  assert.equal(events.find((e) => e.type === 'suspended')?.by, eat.id);
  world.food = 19;
  ctls.get(eat.id)!.done();
  assert.equal(arb.find((t) => t.id === eat.id), undefined);
  arb.tick();
  assert.equal(controls.move, follow.id, 'follow resumed');
  assert.ok(events.some((e) => e.type === 'resumed' && e.task.id === follow.id));
});

test('a skill that ran is not a completed goal: retried, then failed goal_unmet', () => {
  const { world, ctls, arb, events } = rig();
  world.food = 5;
  const eat = arb.submit({ kind: 'fed', atLeast: 18 })!;
  for (let i = 0; i < 3; i++) { arb.tick(); ctls.get(eat.id)!.done(); world.food += 1; }
  assert.equal(events.filter((e) => e.type === 'retry').length, 2);
  assert.equal(events.at(-1)?.type, 'failed');
  assert.equal(events.at(-1)?.task.reason, 'goal_unmet');
});

test('goal met in the world completes a task without its skill finishing', () => {
  const { world, arb, events, controls } = rig();
  world.food = 10;
  arb.submit({ kind: 'fed', atLeast: 18 });
  arb.tick();
  world.food = 20;
  arb.tick();
  assert.equal(events.at(-1)?.type, 'done');
  assert.equal(controls.move, null);
});

test('stop releases every control synchronously, from any state', () => {
  const { world, controls, arb } = rig();
  arb.submit({ kind: 'follow', player: 'P', distance: 3 }, { slot: 'directive' });
  arb.tick();
  world.food = 10;
  arb.submit({ kind: 'fed', atLeast: 18 }, { priority: PRIORITY.reflex });
  arb.tick(); // follow suspended, eat running
  arb.submit({ kind: 'at', pos: [1, 2, 3], range: 1 }, { priority: 5 }); // pending
  arb.stop();
  assert.deepEqual(controls, { move: null, look: null, hands: null });
  assert.equal(arb.tasks().length, 0);
});

test('a superseding directive cancels the old one; stale generations are rejected', () => {
  const { arb, events, controls } = rig();
  const g1 = arb.nextGeneration();
  const a = arb.submit({ kind: 'follow', player: 'P', distance: 3 }, { slot: 'directive', generation: g1 })!;
  arb.tick();
  const g2 = arb.nextGeneration();
  const b = arb.submit({ kind: 'near_player', player: 'P', distance: 3 }, { slot: 'directive', generation: g2 })!;
  assert.equal(events.find((e) => e.task.id === a.id && e.type === 'cancelled')?.task.reason, 'superseded');
  assert.equal(arb.submit({ kind: 'follow', player: 'Q', distance: 3 }, { slot: 'directive', generation: g1 }), null);
  assert.equal(events.at(-1)?.type, 'rejected');
  arb.tick();
  assert.equal(controls.move, b.id);
});

test('late callbacks from a cancelled or suspended skill are ignored', () => {
  const { world, arb, ctls, events } = rig();
  const f = arb.submit({ kind: 'near_player', player: 'P', distance: 3 })!;
  arb.tick();
  const stale = ctls.get(f.id)!;
  world.food = 10;
  arb.submit({ kind: 'fed', atLeast: 18 }, { priority: PRIORITY.reflex });
  arb.tick(); // near_player suspended
  stale.fail('blocked');
  stale.done();
  assert.ok(stale.token.cancelled);
  assert.ok(arb.find((t) => t.id === f.id && t.state === 'suspended'));
  assert.ok(!events.some((e) => e.task.id === f.id && (e.type === 'failed' || e.type === 'done')));
});

test('a goal no skill can do fails cleanly', () => {
  const { arb, events } = rig();
  arb.submit({ kind: 'have', item: 'oak_log', count: 64 });
  arb.tick();
  assert.equal(events.at(-1)?.task.reason, 'no_skill');
});

test('tasks persist as plain JSON and resume after a restore', () => {
  const a = rig();
  a.arb.submit({ kind: 'follow', player: 'P', distance: 3 }, { slot: 'directive', requester: 'P' });
  a.arb.tick();
  const saved = JSON.stringify(a.arb.snapshot());
  const b = rig();
  b.arb.restore(JSON.parse(saved) as TaskRecord[]);
  b.arb.tick();
  const [t] = b.arb.tasks();
  assert.equal(t?.state, 'running');
  assert.equal(t?.requester, 'P');
  assert.equal(b.controls.move, t?.id);
  // ids continue after restore instead of colliding
  const next = b.arb.submit({ kind: 'fed', atLeast: 18 })!;
  assert.notEqual(next.id, t?.id);
});

test('two agents in one process: independent arbiters, ids carry the agent', () => {
  const a = rig(), b = new Arbiter('a2', () => a.world, () => null);
  const ta = a.arb.submit({ kind: 'follow', player: 'P', distance: 3 })!;
  const tb = b.submit({ kind: 'follow', player: 'P', distance: 3 })!;
  assert.equal(ta.agentId, 'a1'); assert.equal(tb.agentId, 'a2');
  assert.notEqual(ta.id, tb.id);
  b.stop();
  assert.equal(a.arb.tasks().length, 1);
});

test('goal predicates and splitting', () => {
  const w: WorldView = { agentId: 'a', pos: [0, 64, 0], food: 12, health: 20, inventory: { oak_log: 10 }, playerPos: (n) => (n === 'P' ? [2, 64, 0] : null), entityPos: () => null };
  assert.equal(isComplete({ kind: 'follow', player: 'P', distance: 3 }, w), null);
  assert.equal(isComplete({ kind: 'near_player', player: 'P', distance: 3 }, w), true);
  assert.equal(isComplete({ kind: 'near_player', player: 'Q', distance: 3 }, w), false);
  assert.equal(isComplete({ kind: 'at', pos: [0, 80, 1], range: 1.5, xz: true }, w), true);
  assert.equal(isComplete({ kind: 'have', item: 'oak_log', count: 10 }, w), true);
  assert.deepEqual(splitGoal({ kind: 'have', item: 'oak_log', count: 65 }, 2).map((g) => (g as { count: number }).count), [33, 32]);
});

test('eat reflex waits for a pause unless food is low or it has waited too long', () => {
  const { arb } = rig();
  const eat = new EatReflex(arb, { maxWaitTicks: 5 });
  const live = () => arb.find((t) => t.slot === 'reflex:eat');
  eat.tick({ food: 14, hasFood: true, inCombat: false, moving: true });
  assert.equal(live(), undefined, 'moving: wait for a pause');
  for (let i = 0; i < 5; i++) eat.tick({ food: 14, hasFood: true, inCombat: false, moving: true });
  assert.ok(live(), 'waited long enough: eat anyway');
  eat.tick({ food: 14, hasFood: true, inCombat: true, moving: false });
  assert.equal(live(), undefined, 'cancelled when a fight starts');
  eat.tick({ food: 6, hasFood: true, inCombat: false, moving: true });
  assert.ok(live(), 'too hungry to sprint: eat now');
  arb.stop();
  eat.tick({ food: 3, hasFood: false, inCombat: false, moving: false });
  assert.equal(live(), undefined, 'nothing to eat');
});

test('pause (death) releases every control and grants nothing until unpaused; the task then resumes', () => {
  const { controls, arb, events } = rig();
  const follow = arb.submit({ kind: 'follow', player: 'P', distance: 3 }, { slot: 'directive' })!;
  arb.tick();
  assert.equal(controls.move, follow.id);
  arb.pause('died');
  assert.deepEqual(controls, { move: null, look: null, hands: null });
  assert.equal(arb.find((t) => t.id === follow.id)?.state, 'suspended');
  for (let i = 0; i < 5; i++) arb.tick();
  assert.equal(controls.move, null, 'nothing runs while paused');
  arb.unpause();
  arb.tick();
  assert.equal(controls.move, follow.id);
  assert.ok(events.some((e) => e.type === 'resumed' && e.task.id === follow.id));
});

test('after a respawn: follow resumes only if the player is visible; an errand that killed us twice is dropped', () => {
  const { world } = rig();
  const rec = (id: string, goal: TaskRecord['goal']): TaskRecord => ({ id, agentId: 'a1', goal, assignee: 'a1', priority: 50, source: 'player', generation: 0, state: 'suspended', attempts: 0, createdTick: 0 });
  const follow = rec('a1:1', { kind: 'follow', player: 'P', distance: 3 });
  const go = rec('a1:2', { kind: 'at', pos: [10, 0, 10], range: 1.4 });
  let r = planAfterRespawn([follow, go], world, new Map([['a1:1', 1], ['a1:2', 1]]));
  assert.deepEqual(r.resume.map((t) => t.id), ['a1:1', 'a1:2']);
  r = planAfterRespawn([follow, go], { ...world, playerPos: () => null }, new Map([['a1:2', 2]]));
  assert.deepEqual(r.abandon.map((a) => `${a.task.id}:${a.reason}`), ['a1:1:cant_see_player', 'a1:2:died_again']);
  assert.match(respawnLine({ cause: 'zombie', pos: [1, 64, 2], resumed: [follow], abandoned: [] }), /^ugh, died to a zombie \(my stuff's at 1 64 2\)\. Coming back to you$/);
  assert.match(respawnLine({ cause: 'lava', pos: [1, 64, 2], resumed: [], abandoned: [{ task: follow, reason: 'cant_see_player' }] }), /burned in lava.*send me coords/);
});
